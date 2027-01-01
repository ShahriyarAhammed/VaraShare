"""FR-04 Smart matching: compare routes using lat/lng + user-specified radius."""
import math
from datetime import timedelta
from typing import Iterator

from .models import Ride, User


def haversine(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    # Clamp for floating-point safety on near-antipodal points.
    a = min(1.0, max(0.0, a))
    return 2 * r * math.asin(math.sqrt(a))


def _valid_points(poly) -> Iterator[tuple[float, float]]:
    """Yield well-formed (lat, lng) pairs, skipping malformed polyline entries."""
    if not isinstance(poly, (list, tuple)):
        return
    for pt in poly:
        if not isinstance(pt, (list, tuple)) or len(pt) < 2:
            continue
        try:
            plat, plng = float(pt[0]), float(pt[1])
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(plat) and math.isfinite(plng)):
            continue
        if not (-90.0 <= plat <= 90.0 and -180.0 <= plng <= 180.0):
            continue
        yield plat, plng


def _nearest(lat: float, lng: float, poly: list) -> tuple[int, float]:
    best_i, best_d = -1, float("inf")
    for i, (plat, plng) in enumerate(_valid_points(poly)):
        d = haversine(lat, lng, plat, plng)
        if d < best_d:
            best_i, best_d = i, d
    return best_i, best_d


def gender_ok(me: User, my_ride: Ride, other: User, other_ride: Ride) -> bool:
    """Both parties' preferences must be satisfied (FR-05)."""
    if my_ride.gender_pref != "any" and other.gender != my_ride.gender_pref:
        return False
    if other_ride.gender_pref != "any" and me.gender != other_ride.gender_pref:
        return False
    return True


def time_ok(my: Ride, other: Ride, window: timedelta = timedelta(minutes=30)) -> bool:
    """Scheduled rides must depart within +/- window; instant rides match normally."""
    if my.departure_time is None or other.departure_time is None:
        return True
    a, b = my.departure_time, other.departure_time
    # Normalize naive/aware comparisons defensively.
    if (a.tzinfo is None) != (b.tzinfo is None):
        a = a.replace(tzinfo=None)
        b = b.replace(tzinfo=None)
    delta = a - b
    if delta.total_seconds() < 0:
        delta = -delta
    return delta <= window


def route_match(my: Ride, other: Ride, *, symmetric: bool = False) -> tuple[bool, float, float]:
    """Returns (matched, start_distance_km, end_distance_km).

    Matches if:
      * start is within my start radius AND end within my end radius, or
      * my start/end lie within my own radius of the other's polyline, in the
        same travel direction (similar route / on the way).

    ``symmetric=True`` additionally requires the other route's own radius
    tolerances to be satisfied; the default ``False`` keeps legacy behavior.
    """
    rs, re_ = my.start_radius_km, my.end_radius_km
    ds = haversine(my.start_lat, my.start_lng, other.start_lat, other.start_lng)
    de = haversine(my.end_lat, my.end_lng, other.end_lat, other.end_lng)
    if ds <= rs and de <= re_:
        if not symmetric:
            return True, ds, de
        ors = other.start_radius_km if other.start_radius_km is not None else rs
        ore = other.end_radius_km if other.end_radius_km is not None else re_
        if ds <= ors and de <= ore:
            return True, ds, de

    valid_poly = list(_valid_points(other.polyline))
    if len(valid_poly) >= 2:
        i_s, d_s = _nearest(my.start_lat, my.start_lng, valid_poly)
        i_e, d_e = _nearest(my.end_lat, my.end_lng, valid_poly)
        if i_s >= 0 and i_e >= 0 and d_s <= rs and d_e <= re_ and i_s < i_e:
            if not symmetric:
                return True, d_s, d_e
            ors = other.start_radius_km if other.start_radius_km is not None else rs
            ore = other.end_radius_km if other.end_radius_km is not None else re_
            if d_s <= ors and d_e <= ore:
                return True, d_s, d_e
    return False, ds, de
