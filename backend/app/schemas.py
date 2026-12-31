from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, EmailStr, Field

Gender = Literal["male", "female", "other", "prefer_not_to_say"]
GenderPref = Literal["any", "male", "female"]
PhoneStr = str


class SignupIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: EmailStr
    phone: str = Field(min_length=7, max_length=20, pattern=r"^\+?[0-9\s\-()]{7,20}$")
    password: str = Field(min_length=6)
    gender: Gender


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"


class ProfileUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    phone: Optional[str] = Field(default=None, min_length=7, max_length=20, pattern=r"^\+?[0-9\s\-()]{7,20}$")
    gender: Gender  # required (422 on missing/blank/None/invalid)


class AvailabilityIn(BaseModel):
    is_available: bool


class ReviewOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    rating: int
    comment: str
    created_at: datetime
    reviewer_name: Optional[str] = None


class UserOut(BaseModel):
    id: int
    name: str
    email: EmailStr
    phone: str
    gender: str
    avatar_url: Optional[str] = None
    is_available: bool
    avg_rating: Optional[float]
    review_count: int
    completed_rides_count: int = 0
    created_at: datetime
    reviews: list[ReviewOut] = []


class RideIn(BaseModel):
    start_name: str = Field(min_length=1, max_length=255)
    start_lat: float = Field(ge=-90, le=90)
    start_lng: float = Field(ge=-180, le=180)
    end_name: str = Field(min_length=1, max_length=255)
    end_lat: float = Field(ge=-90, le=90)
    end_lng: float = Field(ge=-180, le=180)
    start_radius_km: float = Field(default=2.0, gt=0, le=50)
    end_radius_km: float = Field(default=2.0, gt=0, le=50)
    gender_pref: GenderPref = "any"
    departure_time: Optional[datetime] = None  # NULL = instant ride
    polyline: list[list[float]] = []


class RideOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    start_name: str
    start_lat: float
    start_lng: float
    end_name: str
    end_lat: float
    end_lng: float
    start_radius_km: float
    end_radius_km: float
    gender_pref: str
    departure_time: Optional[datetime] = None
    polyline: list
    is_active: bool
    created_at: datetime


class MatchOut(BaseModel):
    """Anonymised match: no name / user id exposed (FR-04)."""
    ride_id: int
    start_name: str
    end_name: str
    start_lat: float
    start_lng: float
    end_lat: float
    end_lng: float
    polyline: list
    departure_time: Optional[datetime] = None
    avatar_url: Optional[str] = None
    gender: Optional[str] = None
    owner_created_at: Optional[datetime] = None
    completed_rides_count: int = 0
    avg_rating: Optional[float]
    review_count: int
    start_distance_km: float
    end_distance_km: float


class RequestIn(BaseModel):
    from_ride_id: int


class RequestStatusIn(BaseModel):
    status: Literal["accepted", "rejected", "completed", "cancelled"]


class RequestOut(BaseModel):
    id: int
    status: str
    direction: Literal["incoming", "outgoing"]
    ride_id: int
    from_ride_id: int
    other_start_name: str
    other_end_name: str
    other_departure_time: Optional[datetime] = None
    other_avg_rating: Optional[float]
    # Two-step completion state
    completion_requested_by: Optional[int] = None
    completion_requested_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    other_avatar_url: Optional[str] = None
    other_created_at: Optional[datetime] = None
    other_completed_rides_count: int = 0
    # Revealed only after the request is accepted
    other_user_id: Optional[int] = None
    other_name: Optional[str] = None
    other_gender: Optional[str] = None
    other_phone: Optional[str] = None
    created_at: datetime


class ReviewIn(BaseModel):
    reviewee_id: int
    rating: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=1000)


class ReportIn(BaseModel):
    reason: str = Field(min_length=1, max_length=100)
    details: str = Field(min_length=10, max_length=2000)