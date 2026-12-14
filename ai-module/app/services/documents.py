"""Extract document text without rendering HTML or opening attachments."""
from email import policy
from email.parser import BytesParser
from io import BytesIO

from pypdf import PdfReader

LIMIT = 100_000


def extract_document(data: bytes, mime: str) -> str | None:
    if mime == "text/plain":
        text = data[:LIMIT * 4].decode("utf-8-sig", errors="replace")
    elif mime == "message/rfc822":
        message = BytesParser(policy=policy.default).parsebytes(data)
        body = message.get_body(preferencelist=("plain",))
        text = body.get_content() if body else ""
    elif mime == "application/pdf":
        pdf = PdfReader(BytesIO(data))
        chunks = []
        remaining = LIMIT
        from app.services.media import MAX_PAGES, scan_page
        for index, page in enumerate(pdf.pages):
            chunk = (page.extract_text() or "")[:remaining]
            if not chunk.strip() and index < MAX_PAGES:
                chunk = scan_page(data, index)[:remaining]
            chunks.append(chunk)
            remaining -= len(chunk) + 1
            if remaining <= 0:
                break
        text = "\n".join(chunks)
    else:
        return None
    return text[:LIMIT].strip() or None


def describe_media(path: str, mime: str) -> str:
    """Read local container properties only. Never present them as OCR."""
    import wave
    import cv2

    if mime == "audio/wav":
        try:
            with wave.open(path, "rb") as stream:
                return (f"WAV audio, {stream.getnchannels()} channel(s), "
                        f"{stream.getframerate()} Hz, "
                        f"{stream.getnframes() / stream.getframerate():.2f} s.")
        except (OSError, EOFError, wave.Error, ZeroDivisionError):
            pass
    if mime.startswith("video/"):
        clip = cv2.VideoCapture(path)
        try:
            if clip.isOpened():
                width = int(clip.get(cv2.CAP_PROP_FRAME_WIDTH))
                height = int(clip.get(cv2.CAP_PROP_FRAME_HEIGHT))
                fps = clip.get(cv2.CAP_PROP_FPS)
                if width > 0 and height > 0 and fps > 0:
                    return f"Video container, {width} x {height}, {fps:.2f} fps."
        finally:
            clip.release()
    return "Container metadata unavailable."
