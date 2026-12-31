"""WebSocket signaling server for in-app WebRTC voice calls (FR-07)."""
import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import and_, or_, select

from ..database import SessionLocal
from ..models import RideRequest, User
from ..security import decode_token

router = APIRouter()
connections: dict[int, WebSocket] = {}


async def notify_user(user_id: int, payload: dict) -> bool:
    """Push a server-originated event to a connected user (no-op if offline)."""
    peer = connections.get(user_id)
    if not peer:
        return False
    try:
        await peer.send_text(json.dumps(payload))
        return True
    except Exception:
        return False


def _can_call(a: int, b: int) -> bool:
    """Calls allowed only between users with an accepted/completed request."""
    with SessionLocal() as db:
        return db.scalar(select(RideRequest.id).where(
            RideRequest.status.in_(["accepted", "completed"]),
            or_(and_(RideRequest.owner_id == a, RideRequest.requester_id == b),
                and_(RideRequest.owner_id == b, RideRequest.requester_id == a)))) is not None


@router.websocket("/ws")
async def ws(websocket: WebSocket, token: str):
    uid = decode_token(token)
    if not uid:
        await websocket.close(code=4401)
        return
    with SessionLocal() as db:
        user = db.get(User, uid)
        name = user.name if user else "User"
    await websocket.accept()
    connections[uid] = websocket
    try:
        while True:
            msg = json.loads(await websocket.receive_text())
            to = int(msg.get("to", 0))
            if msg.get("type") == "call-offer" and not _can_call(uid, to):
                await websocket.send_text(json.dumps({"type": "call-error", "reason": "Not allowed"}))
                continue
            peer = connections.get(to)
            if not peer:
                await websocket.send_text(json.dumps({"type": "call-error", "from": to,
                                                      "reason": "User is offline"}))
                continue
            msg["from"] = uid
            msg["from_name"] = name
            await peer.send_text(json.dumps(msg))
    except (WebSocketDisconnect, ValueError, json.JSONDecodeError):
        pass
    finally:
        if connections.get(uid) is websocket:
            connections.pop(uid, None)
