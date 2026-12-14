"""Groq LLM-based forensic summary provider.

Sends structured analysis data to the Groq Chat Completions API and
receives a five-section forensic narrative. The provider reports itself
available only when a valid API key is configured AND the rate limiter
has capacity. The API key is never logged or exposed in any output.

The system prompt instructs the LLM to produce exactly five labeled
sections using professional, court-appropriate forensic language while
referencing concrete evidence values from the analysis context.
"""

from __future__ import annotations

import logging
import os
import re
from typing import TYPE_CHECKING

import httpx

from app.services.summarization.base import (
    ProviderError,
    SummaryProvider,
    SummaryResult,
    _now_iso,
)
from app.services.summarization.rate_limiter import RateLimiter

if TYPE_CHECKING:
    from app.services.summarization.context import AnalysisContext

logger = logging.getLogger(__name__)

# Groq Chat Completions API endpoint (OpenAI-compatible)
GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions"

# Default model when GROQ_MODEL env var is not set
DEFAULT_MODEL = "llama-3.3-70b-versatile"

# The five required forensic section labels in order
REQUIRED_SECTIONS = [
    "Executive Summary",
    "Key Findings",
    "Integrity Assessment",
    "Risk Assessment",
    "Recommended Actions",
]

# System prompt instructing the LLM to produce a forensic summary
FORENSIC_SYSTEM_PROMPT = """You are a digital forensics expert producing a formal evidence analysis summary for court documentation.

You MUST structure your response with EXACTLY five labeled sections using the following headers (each preceded by "## "):

## Executive Summary
Provide a concise overview of the evidence item, its type, and the primary findings of the analysis. State the authenticity score and overall assessment clearly.

## Key Findings
List the most significant findings from the analysis. Reference specific metadata values, extracted text characteristics, and classification results. Use concrete data points rather than generic statements.

## Integrity Assessment
Evaluate the integrity of the evidence based on detected anomalies, metadata consistency, and blockchain verification status. Reference specific anomaly types and counts. Explain observed indicators only. The score is an uncalibrated heuristic. Never infer authenticity, admissibility or a probability of manipulation from it.

## Risk Assessment
Assess the risk level based on the authenticity score, anomaly severity, and classification context. Quantify risk using the score values provided. Identify specific concerns that may affect admissibility.

## Recommended Actions
Provide actionable recommendations for the forensic investigator based on the findings. Reference specific anomalies or metadata gaps that require follow-up. Suggest chain-of-custody verification steps if appropriate.

RULES:
- Reference CONCRETE values from the provided analysis data (scores, anomaly types, metadata fields, classification labels).
- Use professional forensic language appropriate for court documentation.
- Do NOT use speculative language; base all statements on the provided data.
- Do NOT include any information not present in the analysis context.
- Each section MUST have substantive content (at least one sentence).
- Output ONLY the five sections with their headers. Do not add any preamble, conclusion, or additional sections."""


class GroqProvider(SummaryProvider):
    """LLM-based forensic summary provider using the Groq API.

    Reads configuration from environment variables at construction time.
    The API key is stored privately and is never included in any log
    output, error message, or API response.

    Args:
        api_key: Groq API key. If None, reads from GROQ_API_KEY env var.
        model: Model identifier. If None, reads from GROQ_MODEL env var
            or defaults to "llama-3.3-70b-versatile".
        rate_limiter: Shared RateLimiter instance for quota tracking.
        timeout_seconds: HTTP request timeout in seconds. Defaults to 10.0.
    """

    name: str = "groq"
    priority: int = 10

    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        rate_limiter: RateLimiter | None = None,
        timeout_seconds: float = 10.0,
    ) -> None:
        # Read API key from parameter or environment; never log the value
        self._api_key: str = api_key if api_key is not None else os.getenv("GROQ_API_KEY", "")
        # Read model from parameter, environment, or use default
        self._model: str = model or os.getenv("GROQ_MODEL") or DEFAULT_MODEL
        # Rate limiter (shared instance or create a new one)
        self._rate_limiter: RateLimiter = rate_limiter or RateLimiter()
        # HTTP timeout for Groq API calls
        self._timeout: float = timeout_seconds

        # Log configuration at INFO level WITHOUT exposing the API key
        logger.info(
            "GroqProvider initialized: model=%s, available=%s",
            self._model,
            self.is_available(),
        )

    @property
    def rate_limiter(self) -> RateLimiter:
        """Expose the rate limiter for shared use across services."""
        return self._rate_limiter

    def is_available(self) -> bool:
        """Check whether this provider can currently service a request.

        Returns True only when BOTH conditions are met:
        1. The API key is set and non-empty (after stripping whitespace)
        2. The rate limiter reports capacity is available

        Returns:
            True if the provider is ready to handle a request.
        """
        has_key = bool(self._api_key.strip())
        within_limits = not self._rate_limiter.is_rate_limited()
        return has_key and within_limits

    async def summarize(self, context: "AnalysisContext") -> SummaryResult:
        """Produce a forensic summary by calling the Groq Chat Completions API.

        Always sends the request regardless of whether the AnalysisContext
        is empty — the call decision depends only on availability (API key
        present and not rate-limited), never on context content (Req 2.6).

        Args:
            context: Structured analysis context (never raw files/binary).

        Returns:
            SummaryResult with the five-section forensic narrative.

        Raises:
            ProviderError: If the API call fails or the response is invalid.
        """
        # Pre-flight checks: raise ProviderError for missing key or rate-limited
        if not self._api_key.strip():
            raise ProviderError("groq", "missing_api_key")
        if self._rate_limiter.is_rate_limited():
            raise ProviderError("groq", "rate_limited")

        # Record the request BEFORE making the call (Req 4.1)
        self._rate_limiter.record_request()

        # Build the request payload
        payload = {
            "model": self._model,
            "messages": [
                {"role": "system", "content": FORENSIC_SYSTEM_PROMPT},
                {"role": "user", "content": context.to_prompt_payload()},
            ],
            "temperature": 0.3,
            "max_tokens": 2048,
        }

        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }

        # Make the API call with the configured timeout (Req 5.1, 5.2)
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                resp = await client.post(
                    GROQ_API_URL,
                    headers=headers,
                    json=payload,
                )
                resp.raise_for_status()
                response_json = resp.json()
        except httpx.TimeoutException as e:
            # Timeout after 10 seconds — never include the API key (Req 10.5)
            raise ProviderError("groq", f"api_error:{type(e).__name__}") from e
        except httpx.HTTPError as e:
            # HTTP errors (4xx/5xx including auth failures) — never include
            # the API key in the reason string (Req 10.5)
            raise ProviderError("groq", f"api_error:{type(e).__name__}") from e

        # Validate the response against the expected Chat Completions schema.
        # Raise ProviderError("groq", "malformed_response") WITHOUT normalizing
        # or repairing when the JSON does not match the expected shape (Req 1.6).
        text = _extract_message(response_json)

        # Raise on empty output
        if not text.strip():
            raise ProviderError("groq", "empty_response")

        # Strict format enforcement: exactly five labeled forensic sections
        # required. Fewer or more sections are rejected (Req 8.2).
        if not _has_exactly_five_sections(text):
            raise ProviderError("groq", "invalid_section_count")

        return SummaryResult(
            summary=text,
            provider="groq",
            generated_at=_now_iso(),
            model=self._model,
        )


def _extract_message(response_json: dict) -> str:
    """Extract the assistant message text from a Groq Chat Completions response.

    Validates the response against the expected OpenAI-compatible Chat
    Completions schema structure. Raises ProviderError("groq",
    "malformed_response") WITHOUT attempting to normalize or repair the
    response when it does not match the expected shape (Req 1.6).

    Expected schema:
        { "choices": [ { "message": { "content": "..." } } ] }

    Args:
        response_json: Parsed JSON response from the Groq API.

    Returns:
        The message content string from the first choice.

    Raises:
        ProviderError: If the response does not match the expected schema.
    """
    try:
        choices = response_json["choices"]
        if not isinstance(choices, list) or len(choices) == 0:
            raise ProviderError("groq", "malformed_response")
        first_choice = choices[0]
        if not isinstance(first_choice, dict):
            raise ProviderError("groq", "malformed_response")
        message = first_choice["message"]
        if not isinstance(message, dict):
            raise ProviderError("groq", "malformed_response")
        content = message["content"]
        if not isinstance(content, str):
            raise ProviderError("groq", "malformed_response")
        return content
    except (KeyError, TypeError, IndexError):
        raise ProviderError("groq", "malformed_response")


def _has_exactly_five_sections(text: str) -> bool:
    """Check whether the summary text contains exactly five labeled forensic sections.

    Counts all markdown section headers (lines starting with "## ") in the
    text. The summary is accepted only when there are exactly five section
    headers AND all five required forensic sections are present. A summary
    with fewer or more labeled sections is rejected even if it references
    evidence data and uses professional forensic language (Req 8.2).

    Args:
        text: The candidate forensic summary text.

    Returns:
        True if exactly five section headers are found and they match
        the required forensic sections.
    """
    # Count all ## section headers in the text
    section_headers = re.findall(r"^##\s+.+$", text, re.MULTILINE)
    if len(section_headers) != 5:
        return False

    # Verify all required sections are present
    for section_name in REQUIRED_SECTIONS:
        pattern = rf"^##\s+{re.escape(section_name)}\s*$"
        if not re.search(pattern, text, re.MULTILINE):
            return False

    return True
