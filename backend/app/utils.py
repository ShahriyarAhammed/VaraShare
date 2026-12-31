from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .models import Review, RideRequest


def first_review_ids_subq(user_id: int):
    """Subquery of only the FIRST review per (reviewer_id, reviewee_id) pair for user_id."""
    return (
        select(func.min(Review.id))
        .where(Review.reviewee_id == user_id)
        .group_by(Review.reviewer_id)
    )


def rating_stats(db: Session, user_id: int) -> tuple[float | None, int]:
    """Average/count count only the first review from each reviewer (pair-limit safe)."""
    avg, cnt = db.execute(
        select(func.avg(Review.rating), func.count(Review.id))
        .where(Review.id.in_(first_review_ids_subq(user_id)))
    ).one()
    return (round(float(avg), 2) if avg is not None else None), int(cnt)


def completed_rides_count(db: Session, user_id: int) -> int:
    """Completed RideRequests where user participated (as requester or ride owner)."""
    return int(db.scalar(
        select(func.count(RideRequest.id)).where(
            or_(RideRequest.owner_id == user_id, RideRequest.requester_id == user_id),
            RideRequest.status == "completed",
        )
    ) or 0)
