"""FR-04 Smart matching: compare routes using lat/lng + user-specified radius."""
import math

from .models import Ride, User


def haversine(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def _nearest(lat: float, lng: float, poly: list) -> tuple[int, float]:
    best_i, best_d = -1, float("inf")
    for i, (plat, plng) in enumerate(poly):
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


def route_match(my: Ride, other: Ride) -> tuple[bool, float, float]:
    """Returns (matched, start_distance_km, end_distance_km).

    Matches if:
      * start is within my start radius AND end within my end radius, or
      * my start/end lie within their own radius of the other's polyline, in the
        same travel direction (similar route / on the way).
    """
    rs, re_ = my.start_radius_km, my.end_radius_km
    ds = haversine(my.start_lat, my.start_lng, other.start_lat, other.start_lng)
    de = haversine(my.end_lat, my.end_lng, other.end_lat, other.end_lng)
    if ds <= rs and de <= re_:
        return True, ds, de

    poly = other.polyline or []
    if len(poly) >= 2:
        i_s, d_s = _nearest(my.start_lat, my.start_lng, poly)
        i_e, d_e = _nearest(my.end_lat, my.end_lng, poly)
        if d_s <= rs and d_e <= re_ and i_s < i_e:
            return True, d_s, d_e
    return False, ds, de
