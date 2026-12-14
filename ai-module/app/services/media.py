"""Local, bounded extraction. Originals never leave the analysis service here."""
import json
import os
import threading
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

# PDFium is not thread safe. Serialize rendering across request workers.
_pdf_lock = threading.Lock()
_ocr_lock = threading.Lock()
MAX_PAGES = 20
MAX_SECONDS = 300
MAX_FRAMES = 8


@lru_cache(maxsize=1)
def _reader():
    from rapidocr_onnxruntime import RapidOCR
    return RapidOCR()


def read_pixels(bgr):
    import pytesseract
    try:
        return pytesseract.image_to_string(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB), timeout=10).strip()
    except pytesseract.TesseractNotFoundError:
        with _ocr_lock:
            lines, _ = _reader()(bgr)
            return "\n".join(line[1] for line in (lines or []))


def scan_page(data, index):
    import pypdfium2 as pdfium
    with _pdf_lock, pdfium.PdfDocument(data) as doc:
        page = doc[index]
        scale = min(2.5, 2000 / max(page.get_size()))
        bitmap = page.render(scale=scale)
        rgb = np.array(bitmap.to_pil().convert("RGB"))
    return read_pixels(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))


@lru_cache(maxsize=1)
def _model(directory):
    from vosk import Model
    return Model(directory)


def transcribe(path):
    import soundfile as sf
    from vosk import KaldiRecognizer
    fallback = Path(__file__).resolve().parents[2] / "models" / "vosk-model-small-en-us-0.15"
    directory = os.getenv("VOSK_MODEL_PATH") or str(fallback)
    if not directory or not Path(directory).is_dir():
        return None, "Speech recognition unavailable. Configure a local Vosk model."
    try:
        audio = sf.SoundFile(path)
    except sf.LibsndfileError:
        return None, "Audio codec unsupported. Manual review required."
    with audio:
        recognizer = KaldiRecognizer(_model(directory), 16000)
        phrases = []
        for _ in range(MAX_SECONDS):
            block = audio.read(audio.samplerate, dtype="float32", always_2d=True)
            if not len(block):
                break
            mono = block.mean(axis=1)
            samples = np.interp(np.arange(0, len(mono), audio.samplerate / 16000),
                                np.arange(len(mono)), mono)
            pcm = (samples.clip(-1, 1) * 32767).astype("<i2").tobytes()
            if recognizer.AcceptWaveform(pcm):
                phrases.append(json.loads(recognizer.Result())["text"])
        phrases.append(json.loads(recognizer.FinalResult())["text"])
        text = " ".join(filter(None, phrases)).strip()
        note = "Machine transcript. Verify against the recording." if text else "No speech recognized."
        if len(audio) > audio.samplerate * MAX_SECONDS:
            note += " Only the first five minutes were processed."
        return text or None, note


def sample_video(path):
    clip = cv2.VideoCapture(path)
    try:
        count = int(clip.get(cv2.CAP_PROP_FRAME_COUNT))
        fps = clip.get(cv2.CAP_PROP_FPS)
        samples, changes, text = [], [], []
        previous = None
        indices = np.linspace(0, max(count - 1, 0), min(MAX_FRAMES, max(count, 1)), dtype=int)
        for index in indices:
            clip.set(cv2.CAP_PROP_POS_FRAMES, int(index))
            ok, frame = clip.read()
            if not ok:
                continue
            stamp = f"{index / fps:.2f}s" if fps > 0 else f"frame {index}"
            samples.append(stamp)
            gray = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (160, 90))
            if previous is not None:
                changes.append(float(cv2.absdiff(previous, gray).mean()))
            previous = gray
            if frame.shape[1] > 1280:
                frame = cv2.resize(frame, (1280, max(1, int(1280 * frame.shape[0] / frame.shape[1]))))
            extracted = read_pixels(frame)
            if extracted:
                text.append(f"[{stamp}] {extracted}")
        if not samples:
            return None, "No video frames decoded. Manual review required."
        note = f"Sampled {len(samples)} frames at " + ", ".join(samples) + "."
        if changes:
            note += f" Largest mean brightness difference between samples was {max(changes):.1f}/255."
        return "\n".join(text)[:100000] or None, note + " Unsampled frames and soundtrack were not assessed."
    finally:
        clip.release()
