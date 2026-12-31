from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..database import get_db
from ..matching import gender_ok, route_match, time_ok
from ..models import Review, Ride, RideRequest, User
from ..schemas import (MatchOut, RequestIn, RequestOut, RequestStatusIn, ReviewOut, RideIn, RideOut)
from ..security import get_current_user
from ..utils import rating_stats

router = APIRouter(prefix="/api", tags=["rides"])


def _own_ride(db: Session, ride_id: int, user: User) -> Ride:
    ride = db.get(Ride, ride_id)
    if not ride or ride.user_id != user.id:
        raise HTTPException(404, "Ride not found")
    return ride


@router.post("/rides", response_model=RideOut, status_code=201)
def create_ride(data: RideIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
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


@router.get("/rides/{ride_id}/matches", response_model=list[MatchOut])
def matches(ride_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    my = _own_ride(db, ride_id, user)
    candidates = db.execute(
        select(Ride, User).join(User, Ride.user_id == User.id)
        .where(Ride.is_active.is_(True), Ride.user_id != user.id, User.is_available.is_(True))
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
        avg, cnt = rating_stats(db, owner.id)
        out.append(MatchOut(ride_id=ride.id, start_name=ride.start_name, end_name=ride.end_name,
                            start_lat=ride.start_lat, start_lng=ride.start_lng,
                            end_lat=ride.end_lat, end_lng=ride.end_lng, polyline=ride.polyline,
                            departure_time=ride.departure_time,
                            avg_rating=avg, review_count=cnt,
                            start_distance_km=round(ds, 2), end_distance_km=round(de, 2)))
    out.sort(key=lambda m: m.start_distance_km + m.end_distance_km)
    return out


@router.get("/rides/{ride_id}/reviews", response_model=list[ReviewOut])
def ride_owner_reviews(ride_id: int, _: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Detailed reviews for a match, without revealing the owner's identity."""
    ride = db.get(Ride, ride_id)
    if not ride:
        raise HTTPException(404, "Ride not found")
    rows = db.scalars(select(Review).where(Review.reviewee_id == ride.user_id)
                      .order_by(Review.created_at.desc())).all()
    return [ReviewOut(id=r.id, rating=r.rating, comment=r.comment, created_at=r.created_at) for r in rows]


# ---------- Ride requests ----------

@router.post("/rides/{ride_id}/requests", status_code=201)
def send_request(ride_id: int, data: RequestIn, user: User = Depends(get_current_user),
                 db: Session = Depends(get_db)):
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
            other_avg_rating=avg, created_at=r.created_at,
            other_user_id=other.id if revealed else None,
            other_name=other.name if revealed else None,
            other_gender=other.gender if revealed else None,
            other_phone=other.phone if revealed else None))
    return out


@router.patch("/requests/{req_id}")
def update_request(req_id: int, data: RequestStatusIn, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    r = db.get(RideRequest, req_id)
    if not r or user.id not in (r.owner_id, r.requester_id):
        raise HTTPException(404, "Request not found")
    if data.status in ("accepted", "rejected"):
        if r.owner_id != user.id or r.status != "pending":
            raise HTTPException(400, "Only the ride owner can accept/reject a pending request")
    elif data.status == "completed" and r.status != "accepted":
        raise HTTPException(400, "Only accepted rides can be completed")
    r.status = data.status
    db.commit()
    return {"id": r.id, "status": r.status}
