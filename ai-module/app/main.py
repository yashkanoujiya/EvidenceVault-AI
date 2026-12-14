import os
from pathlib import Path

try:
    from dotenv import load_dotenv
    _env_path = Path(__file__).resolve().parent.parent / ".env"
    load_dotenv(_env_path)
except ImportError:
    # python-dotenv not installed; rely on system env vars
    pass

from fastapi import FastAPI

from app.routers.analysis_router import router as analysis_router

app = FastAPI(
    title="EvidenceVault AI Module",
    description="AI-assisted authenticity analysis service for digital evidence",
    version="1.0.0",
)

app.include_router(analysis_router)


@app.get("/health")
async def health():
    """Health check endpoint for service monitoring."""
    return {"status": "healthy", "service": "evidencevault-ai-module", "version": "1.0.0"}
