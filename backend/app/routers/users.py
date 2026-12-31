import asyncio
import base64
import binascii
import hashlib
import re
import time
import urllib.parse
import urllib.request

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..models import Review, RideRequest, User
from ..schemas import AvailabilityIn, ProfileUpdate, ReviewIn, ReviewOut, UserOut
from ..security import get_current_user
from ..utils import completed_rides_count, first_review_ids_subq, rating_stats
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
                   avatar_url=u.avatar_url,
                   is_available=u.is_available, avg_rating=avg, review_count=cnt,
                   completed_rides_count=completed_rides_count(db, u.id),
                   created_at=u.created_at, reviews=_reviews(db, u.id))


@router.get("/users/me", response_model=UserOut)
def me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _user_out(db, user)


@router.patch("/users/me", response_model=UserOut)
def update_me(data: ProfileUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if data.name is not None:
        name = data.name.strip()
        if not name:
            raise HTTPException(422, "Name cannot be blank")
        user.name = name
    if data.phone is not None:
        user.phone = data.phone.strip()
    user.gender = data.gender
    db.commit()
    return _user_out(db, user)


# ---------- Avatar upload ----------
MAX_AVATAR_BYTES = 200 * 1024  # strict max (200 KB) AFTER client-side compression
_DATA_URL_RE = re.compile(r"^data:(image/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$")


def _detect_image_mime(raw: bytes) -> str:
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    raise HTTPException(400, "Only JPEG, PNG, or WEBP images are allowed")


def _upload_cloudinary_sync(raw: bytes, mime: str, data_uri: str) -> str | None:
    """Best-effort upload to Cloudinary when env credentials are configured."""
    cloud = settings.CLOUDINARY_CLOUD_NAME
    if not cloud:
        return None
    params: dict[str, str] = {"file": data_uri}
    if settings.CLOUDINARY_FOLDER:
        params["folder"] = settings.CLOUDINARY_FOLDER
    if settings.CLOUDINARY_UPLOAD_PRESET:
        params["upload_preset"] = settings.CLOUDINARY_UPLOAD_PRESET
    elif settings.CLOUDINARY_API_KEY and settings.CLOUDINARY_API_SECRET:
        ts = str(int(time.time()))
        params["timestamp"] = ts
        params["api_key"] = settings.CLOUDINARY_API_KEY
        sig_str = "&".join(f"{k}={params[k]}" for k in sorted(params) if k != "file") + settings.CLOUDINARY_API_SECRET
        params["signature"] = hashlib.sha1(sig_str.encode()).hexdigest()
    else:
        return None

    body = urllib.parse.urlencode(params).encode()
    url = f"https://api.cloudinary.com/v1_1/{cloud}/image/upload"
    req = urllib.request.Request(url, data=body, method="POST")
    with urllib.request.urlopen(req, timeout=15) as resp:
        import json as _json
        data = _json.loads(resp.read().decode())
        return data.get("secure_url")


@router.post("/users/me/avatar", response_model=UserOut)
async def upload_avatar(request: Request, user: User = Depends(get_current_user),
                        db: Session = Depends(get_db)):
    content_type = (request.headers.get("content-type") or "").lower()
    raw: bytes

    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file") or form.get("avatar")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(422, "Missing image file (field 'file')")
        declared = (getattr(upload, "content_type", "") or "").lower()
        if declared and declared not in ("image/jpeg", "image/jpg", "image/png", "image/webp"):
            raise HTTPException(400, "Only JPEG, PNG, or WEBP images are allowed")
        raw = await upload.read(MAX_AVATAR_BYTES + 1)
    elif "application/json" in content_type:
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(422, "Invalid JSON body")
        data_url = (body or {}).get("data_url") or (body or {}).get("avatar_url") or ""
        m = _DATA_URL_RE.match(str(data_url).strip())
        if not m:
            raise HTTPException(400, "Expected a base64 data URL for JPEG, PNG, or WEBP")
        if len(m.group(2)) > ((MAX_AVATAR_BYTES + 2) // 3) * 4 + 64:
            raise HTTPException(400, f"Image exceeds max size of {MAX_AVATAR_BYTES // 1024} KB after compression")
        try:
            raw = base64.b64decode(m.group(2), validate=False)
        except (binascii.Error, ValueError):
            raise HTTPException(400, "Invalid base64 image data")
    else:
        raise HTTPException(415, "Use multipart/form-data (field 'file') or JSON {data_url}")

    if not raw:
        raise HTTPException(400, "Image file is empty")
    if len(raw) > MAX_AVATAR_BYTES:
        raise HTTPException(400, f"Image exceeds max size of {MAX_AVATAR_BYTES // 1024} KB after compression")

    mime = _detect_image_mime(raw)
    data_uri = f"data:{mime};base64,{base64.b64encode(raw).decode()}"

    avatar_value = data_uri
    if settings.CLOUDINARY_CLOUD_NAME:
        try:
            cloud_url = await asyncio.to_thread(_upload_cloudinary_sync, raw, mime, data_uri)
            if cloud_url:
                avatar_value = cloud_url
        except Exception:
            # Safe fallback: DB-persisted size-capped data URI (survives restarts)
            avatar_value = data_uri

    user.avatar_url = avatar_value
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
