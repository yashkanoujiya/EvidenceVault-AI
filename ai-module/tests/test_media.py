import io

import cv2
import numpy as np
from PIL import Image

from app.services import media
from app.services.documents import extract_document
from app.services.regions import check_regions


def card():
    frame = np.full((260, 900, 3), 255, np.uint8)
    cv2.putText(frame, "EVIDENCE 2026", (35, 150), cv2.FONT_HERSHEY_SIMPLEX,
                3, (0, 0, 0), 6, cv2.LINE_AA)
    return frame


def test_scan():
    data = io.BytesIO()
    Image.fromarray(card()).save(data, format="PDF")
    text = extract_document(data.getvalue(), "application/pdf")
    assert "2026" in text


def test_video(tmp_path):
    path = str(tmp_path / "card.avi")
    writer = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"MJPG"), 1, (900, 260))
    assert writer.isOpened()
    for _ in range(2):
        writer.write(card())
    writer.release()
    text, note = media.sample_video(path)
    assert "2026" in text and "Sampled 2 frames" in note and "1.00s" in text


def test_missing_model(monkeypatch):
    monkeypatch.setenv("VOSK_MODEL_PATH", "nonexistent-test-model")
    assert media.transcribe("unused.wav")[0] is None


def test_low_texture():
    raw = cv2.imencode(".png", np.zeros((200, 200), np.uint8))[1].tobytes()
    assert not check_regions(raw).supported


def test_copied_patch():
    rng = np.random.default_rng(900)
    image = rng.integers(0, 255, size=(500, 500), dtype=np.uint8)
    image[275:475, 275:475] = image[25:225, 25:225]
    assert check_regions(cv2.imencode(".png", image)[1].tobytes()).flagged
