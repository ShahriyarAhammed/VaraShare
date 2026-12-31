from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import Review, RideRequest, User
from ..schemas import AvailabilityIn, ProfileUpdate, ReviewIn, ReviewOut, UserOut
from ..security import get_current_user
from ..utils import first_review_ids_subq, rating_stats
from .signaling import notify_user

router = APIRouter(prefix="/api", tags=["users"])


def _reviews(db: Session, user_id: int) -> list[ReviewOut]:
    rows = db.scalars(select(Review).where(Review.id.in_(first_review_ids_subq(user_id)))
                      .order_by(Review.created_at.desc())).all()
    return [ReviewOut(id=r.id, rating=r.rating, comment=r.comment, created_at=r.created_at,
                      reviewer_name=r.reviewer.name if r.reviewer else None) for r in rows]


def _user_out(db: Session, u: User) -> UserOut:
    avg, cnt = rating_stats(db, u.id)
    return UserOut(id=u.id, name=u.name, email=u.email, phone=u.phone, gender=u.gender,
                   is_available=u.is_available, avg_rating=avg, review_count=cnt,
                   reviews=_reviews(db, u.id))


@router.get("/users/me", response_model=UserOut)
def me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _user_out(db, user)


@router.patch("/users/me", response_model=UserOut)
def update_me(data: ProfileUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if data.name is not None:
        user.name = data.name.strip()
    if data.phone is not None:
        user.phone = data.phone.strip()
    if data.gender is not None:
        user.gender = data.gender
    db.commit()
    return _user_out(db, user)


@router.patch("/users/me/availability", response_model=UserOut)
async def set_availability(data: AvailabilityIn, user: User = Depends(get_current_user),
                           db: Session = Depends(get_db)):
    user.is_available = data.is_available
    cancelled_reqs = []
    if not data.is_available:
        # Auto-cancel only OUTGOING PENDING requests; never touch accepted rides.
        cancelled_reqs = db.scalars(select(RideRequest).where(
            RideRequest.requester_id == user.id,
            RideRequest.status == "pending",
        )).all()
        for r in cancelled_reqs:
            r.status = "cancelled"
            r.completion_requested_by = None
            r.completion_requested_at = None
    db.commit()

    for r in cancelled_reqs:
        await notify_user(r.owner_id, {
            "type": "request_cancelled",
            "request_id": r.id,
            "ride_id": r.ride_id,
            "from_ride_id": r.from_ride_id,
            "status": "cancelled",
            "from": user.id,
            "from_name": user.name,
            "other_user_id": user.id,
            "other_name": user.name,
            "auto_cancelled": True,
            "message": f"{user.name} went unavailable and cancelled their pending ride request",
        })
    return _user_out(db, user)


@router.get("/reviews/given")
def reviews_given(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Review).where(Review.reviewer_id == user.id) #ekdi row ante chaile db.get r beshi ante chaile db.scalars
                      .order_by(Review.created_at.desc())).all()
    return [{"id": r.id, "rating": r.rating, "comment": r.comment, "created_at": r.created_at,
             "reviewee_name": db.get(User, r.reviewee_id).name} for r in rows]


@router.get("/partners")
def partners(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Users I've had an accepted/completed ride with — eligible for review."""
    reqs = db.scalars(select(RideRequest).where(
        RideRequest.status.in_(["accepted", "completed"]),
        or_(RideRequest.owner_id == user.id, RideRequest.requester_id == user.id))).all()
    reviewed = set(db.scalars(select(Review.reviewee_id).where(Review.reviewer_id == user.id)).all())
    seen, out = set(), []
    for r in reqs:
        other = r.requester if r.owner_id == user.id else r.owner
        if other.id in seen:
            continue
        seen.add(other.id)
        out.append({"id": other.id, "name": other.name, "reviewed": other.id in reviewed})
    return out


@router.post("/reviews", response_model=ReviewOut, status_code=201)
def create_review(data: ReviewIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if data.reviewee_id == user.id:
        raise HTTPException(400, "You cannot review yourself")
    if not db.get(User, data.reviewee_id):
        raise HTTPException(404, "User not found")
    r = Review(reviewer_id=user.id, reviewee_id=data.reviewee_id,
               rating=data.rating, comment=data.comment.strip())
    db.add(r)
    db.commit()
    db.refresh(r)
    return ReviewOut(id=r.id, rating=r.rating, comment=r.comment,
                     created_at=r.created_at, reviewer_name=user.name)
