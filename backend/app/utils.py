from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .models import Review


def rating_stats(db: Session, user_id: int) -> tuple[float | None, int]:
    avg, cnt = db.execute(
        select(func.avg(Review.rating), func.count(Review.id)).where(Review.reviewee_id == user_id)
    ).one()
    return (round(float(avg), 2) if avg is not None else None), int(cnt)
