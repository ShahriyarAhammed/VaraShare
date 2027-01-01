from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..database import get_db
from ..matching import gender_ok, route_match, time_ok
from ..models import Report, Review, Ride, RideRequest, User
from ..schemas import (GenderPref, MatchOut, ReportIn, RequestIn, RequestOut, RequestStatusIn, ReviewOut, RideIn, RideOut)
from ..security import get_current_user
from ..utils import completed_rides_count, first_review_ids_subq, rating_stats
from .signaling import notify_user

router = APIRouter(prefix="/api", tags=["rides"])


def _own_ride(db: Session, ride_id: int, user: User) -> Ride:
    ride = db.get(Ride, ride_id)
    if not ride or ride.user_id != user.id:
        raise HTTPException(404, "Ride not found")
    return ride


@router.post("/rides", response_model=RideOut, status_code=201)
def create_ride(data: RideIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.is_suspended:
        raise HTTPException(403, "Your account is suspended and cannot post rides")
    ride = Ride(user_id=user.id, **data.model_dump())
    db.add(ride)
    db.commit()
    db.refresh(ride)
    return ride


@router.get("/rides/mine", response_model=list[RideOut])
def my_rides(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return db.scalars(select(Ride).where(Ride.user_id == user.id).order_by(Ride.created_at.desc())).all()


@router.delete("/rides/{ride_id}", status_code=204)
def deactivate_ride(ride_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ride = _own_ride(db, ride_id, user)
    ride.is_active = False
    db.commit()


def _match_out(db: Session, ride: Ride, owner: User, ds: float, de: float) -> MatchOut:
    avg, cnt = rating_stats(db, owner.id)
    return MatchOut(ride_id=ride.id, start_name=ride.start_name, end_name=ride.end_name,
                    start_lat=ride.start_lat, start_lng=ride.start_lng,
                    end_lat=ride.end_lat, end_lng=ride.end_lng, polyline=ride.polyline or [],
                    departure_time=ride.departure_time,
                    avatar_url=owner.avatar_url, gender=owner.gender,
                    owner_created_at=owner.created_at,
                    completed_rides_count=completed_rides_count(db, owner.id),
                    avg_rating=avg, review_count=cnt,
                    start_distance_km=round(ds, 2), end_distance_km=round(de, 2))


@router.get("/rides/search", response_model=list[MatchOut])
def search_rides(start_lat: float = Query(..., ge=-90, le=90),
                 start_lng: float = Query(..., ge=-180, le=180),
                 end_lat: float = Query(..., ge=-90, le=90),
                 end_lng: float = Query(..., ge=-180, le=180),
                 departure_time: Optional[datetime] = None,
                 radius_km: float = Query(2.0, gt=0, le=50),
                 gender_pref: GenderPref = "any",
                 user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Read-only search: matches active rides against an in-memory route (never saved)."""
    query_ride = Ride(
        user_id=user.id,
        start_name="Search start", start_lat=start_lat, start_lng=start_lng,
        end_name="Search end", end_lat=end_lat, end_lng=end_lng,
        start_radius_km=radius_km, end_radius_km=radius_km,
        gender_pref=gender_pref, departure_time=departure_time,
        polyline=[], is_active=True,
    )
    candidates = db.execute(
        select(Ride, User).join(User, Ride.user_id == User.id)
        .where(Ride.is_active.is_(True), Ride.user_id != user.id,
               User.is_available.is_(True), User.is_suspended.is_(False))
    ).all()
    out = []
    for ride, owner in candidates:
        if not gender_ok(user, query_ride, owner, ride):
            continue
        if not time_ok(query_ride, ride):
            continue
        ok, ds, de = route_match(query_ride, ride)
        if not ok:
            continue
        out.append(_match_out(db, ride, owner, ds, de))
    out.sort(key=lambda m: m.start_distance_km + m.end_distance_km)
    return out


@router.get("/rides/{ride_id}/matches", response_model=list[MatchOut])
def matches(ride_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    my = _own_ride(db, ride_id, user)
    candidates = db.execute(
        select(Ride, User).join(User, Ride.user_id == User.id)
        .where(Ride.is_active.is_(True), Ride.user_id != user.id,
               User.is_available.is_(True), User.is_suspended.is_(False))
    ).all()
    out = []
    for ride, owner in candidates:
        if not gender_ok(user, my, owner, ride):
            continue
        if not time_ok(my, ride):
            continue
        ok, ds, de = route_match(my, ride)
        if not ok:
            continue
        out.append(_match_out(db, ride, owner, ds, de))
    out.sort(key=lambda m: m.start_distance_km + m.end_distance_km)
    return out


@router.get("/rides/{ride_id}/reviews", response_model=list[ReviewOut])
def ride_owner_reviews(ride_id: int, _: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Detailed reviews for a match, without revealing the owner's identity."""
    ride = db.get(Ride, ride_id)
    if not ride:
        raise HTTPException(404, "Ride not found")
    rows = db.scalars(select(Review).where(Review.id.in_(first_review_ids_subq(ride.user_id)))
                      .order_by(Review.created_at.desc())).all()
    return [ReviewOut(id=r.id, rating=r.rating, comment=r.comment, created_at=r.created_at) for r in rows]


# ---------- Ride requests ----------

@router.post("/rides/{ride_id}/requests", status_code=201)
async def send_request(ride_id: int, data: RequestIn, user: User = Depends(get_current_user),
                       db: Session = Depends(get_db)):
    if user.is_suspended:
        raise HTTPException(403, "Your account is suspended and cannot send ride requests")
    target = db.get(Ride, ride_id)
    if not target or not target.is_active:
        raise HTTPException(404, "Ride not found")
    mine = _own_ride(db, data.from_ride_id, user)
    owner = db.get(User, target.user_id)
    if owner.id == user.id:
        raise HTTPException(400, "Cannot request your own ride")
    if not owner.is_available:
        raise HTTPException(409, "This user is not accepting requests")
    if not user.is_available:
        raise HTTPException(409, "Turn your availability ON to send requests")
    if not gender_ok(user, mine, owner, target):
        raise HTTPException(403, "Gender preference mismatch")
    exists = db.scalar(select(RideRequest).where(
        RideRequest.ride_id == ride_id, RideRequest.requester_id == user.id,
        RideRequest.status.in_(["pending", "accepted"])))
    if exists:
        raise HTTPException(409, "Request already sent")
    req = RideRequest(ride_id=ride_id, from_ride_id=mine.id, requester_id=user.id, owner_id=owner.id)
    db.add(req)
    db.commit()
    db.refresh(req)

    await notify_user(owner.id, {
        "type": "request_created",
        "request_id": req.id,
        "ride_id": req.ride_id,
        "from_ride_id": req.from_ride_id,
        "status": req.status,
        "from": user.id,
        "from_name": user.name,
        "other_user_id": user.id,
        "other_name": user.name,
        "message": f"{user.name} sent you a ride request ({mine.start_name} → {mine.end_name})",
    })
    return {"id": req.id, "status": req.status}


@router.get("/requests", response_model=list[RequestOut])
def list_requests(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(RideRequest).where(
        or_(RideRequest.owner_id == user.id, RideRequest.requester_id == user.id))
        .order_by(RideRequest.created_at.desc())).all()
    out = []
    for r in rows:
        incoming = r.owner_id == user.id
        other = r.requester if incoming else r.owner
        other_ride = r.from_ride if incoming else r.ride
        avg, _ = rating_stats(db, other.id)
        revealed = r.status in ("accepted", "completed")
        out.append(RequestOut(
            id=r.id, status=r.status, direction="incoming" if incoming else "outgoing",
            ride_id=r.ride_id, from_ride_id=r.from_ride_id,
            other_start_name=other_ride.start_name, other_end_name=other_ride.end_name,
            other_departure_time=other_ride.departure_time,
            other_avg_rating=avg,
            completion_requested_by=r.completion_requested_by,
            completion_requested_at=r.completion_requested_at,
            completed_at=r.completed_at,
            other_avatar_url=other.avatar_url,
            other_created_at=other.created_at,
            other_completed_rides_count=completed_rides_count(db, other.id),
            created_at=r.created_at,
            other_user_id=other.id if revealed else None,
            other_name=other.name if revealed else None,
            other_gender=other.gender,
            other_phone=other.phone if revealed else None))
    return out


@router.patch("/requests/{req_id}")
async def update_request(req_id: int, data: RequestStatusIn, user: User = Depends(get_current_user),
                         db: Session = Depends(get_db)):
    r = db.get(RideRequest, req_id)
    if not r or user.id not in (r.owner_id, r.requester_id):
        raise HTTPException(404, "Request not found")
    peer_id = r.requester_id if user.id == r.owner_id else r.owner_id
    event_type = "request_updated"

    if data.status in ("accepted", "rejected"):
        if r.owner_id != user.id or r.status != "pending":
            raise HTTPException(400, "Only the ride owner can accept/reject a pending request")
        r.status = data.status
        message = (f"{user.name} accepted your ride request" if data.status == "accepted"
                   else f"{user.name} rejected your ride request")
    elif data.status == "cancelled":
        if r.status not in ("pending", "accepted"):
            raise HTTPException(409, "Cannot cancel a completed, rejected, or already cancelled request")
        r.status = "cancelled"
        r.completion_requested_by = None
        r.completion_requested_at = None
        event_type = "request_cancelled"
        message = f"{user.name} cancelled the ride"
    else:  # data.status == "completed"
        if r.status != "accepted":
            raise HTTPException(409, "Only an accepted ride can go through completion confirmation")
        if r.completion_requested_by is None:
            # Step 1: record that THIS user marked it complete; do NOT finalize yet.
            r.completion_requested_by = user.id
            r.completion_requested_at = datetime.now(timezone.utc)
            event_type = "completion_requested"
            message = f"{user.name} marked the ride completed — please confirm"
        elif r.completion_requested_by == user.id:
            # Duplicate click / self-confirmation by the same user is rejected.
            raise HTTPException(409, "Completion already requested by you; waiting for the other user to confirm")
        else:
            # Step 2: the OTHER party confirms -> finalize COMPLETED.
            r.status = "completed"
            r.completed_at = datetime.now(timezone.utc)
            # Completed routes must no longer appear in matches or searches.
            r.ride.is_active = False
            r.from_ride.is_active = False
            event_type = "completion_finalized"
            message = f"{user.name} confirmed ride completion — ride is now completed"

    db.commit()
    db.refresh(r)

    await notify_user(peer_id, {
        "type": event_type,
        "request_id": r.id,
        "ride_id": r.ride_id,
        "from_ride_id": r.from_ride_id,
        "status": r.status,
        "completion_requested_by": r.completion_requested_by,
        "completion_requested_at": r.completion_requested_at.isoformat() if r.completion_requested_at else None,
        "from": user.id,
        "from_name": user.name,
        "other_user_id": user.id,
        "other_name": user.name,
        "message": message,
    })

    return {
        "id": r.id,
        "status": r.status,
        "completion_requested_by": r.completion_requested_by,
        "completion_requested_at": r.completion_requested_at,
        "completed_at": r.completed_at,
    }


@router.post("/requests/{req_id}/report", status_code=201)
def report_request(req_id: int, data: ReportIn, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    r = db.get(RideRequest, req_id)
    if not r or user.id not in (r.owner_id, r.requester_id):
        raise HTTPException(404, "Request not found")
    if r.status not in ("accepted", "completed"):
        raise HTTPException(400, "Only accepted or completed ride requests can be reported")

    reason = data.reason.strip()
    details = data.details.strip()
    if not reason:
        raise HTTPException(422, "A reason is required")
    if len(details) < 10:
        raise HTTPException(422, "Details must be at least 10 characters")

    exists = db.scalar(select(Report.id).where(
        Report.request_id == req_id, Report.reporter_id == user.id))
    if exists:
        raise HTTPException(409, "You have already reported this ride request")

    reported_id = r.requester_id if user.id == r.owner_id else r.owner_id
    report = Report(request_id=req_id, reporter_id=user.id, reported_user_id=reported_id,
                    reason=reason[:100], details=details[:2000])
    db.add(report)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "You have already reported this ride request")

    # Internal moderation check: 3+ DISTINCT reporters -> auto-flag & suspend.
    distinct_reporters = db.scalar(
        select(func.count(func.distinct(Report.reporter_id))).where(Report.reported_user_id == reported_id)
    ) or 0
    if distinct_reporters >= 3:
        target = db.get(User, reported_id)
        if target:
            target.is_flagged = True
            target.is_suspended = True
            db.commit()

    return {"id": report.id, "status": "submitted"}
