from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .models import Review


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
