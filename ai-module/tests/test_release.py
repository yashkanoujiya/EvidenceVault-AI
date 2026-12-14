from app.services.documents import extract_document, LIMIT
from app.services.summarization import _build_default_registry


def test_external_provider_requires_explicit_opt_in(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "test-only")
    monkeypatch.delenv("ALLOW_EXTERNAL_AI", raising=False)
    registry, groq = _build_default_registry()
    assert groq not in registry.providers_by_priority()
    monkeypatch.setenv("ALLOW_EXTERNAL_AI", "true")
    registry, groq = _build_default_registry()
    assert groq in registry.providers_by_priority()


def test_documents():
    assert extract_document(b"hello", "text/plain") == "hello"
    assert len(extract_document(b"a" * (LIMIT + 1), "text/plain")) == LIMIT
    assert extract_document(b"Subject: Demo\r\n\r\nBody", "message/rfc822") == "Body"
    assert extract_document(b"noise", "audio/wav") is None


def test_wav_properties(tmp_path):
    import wave
    from app.services.documents import describe_media
    path = str(tmp_path / "sample.wav")
    with wave.open(path, "wb") as stream:
        stream.setparams((1, 2, 8000, 0, "NONE", "uncompressed"))
        stream.writeframes(bytes(16000))
    description = describe_media(path, "audio/wav")
    assert "8000 Hz" in description and "1.00 s" in description


def test_score_evaluation():
    from evaluate import evaluate
    import pytest
    row = dict(metadata={}, anomalies=[], has_text=False)
    cases = [dict(row, id="a", altered=True), dict(row, id="b", altered=False)]
    results = evaluate(cases, 60)
    assert results["fn"] == results["tn"] == 1
    with pytest.raises(ValueError):
        evaluate(cases[:1], 60)
    with pytest.raises(ValueError):
        evaluate(cases + cases, 60)


def test_pdf_text_layer():
    from io import BytesIO
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, NameObject
    writer = PdfWriter()
    page = writer.add_blank_page(width=200, height=200)
    from pypdf.generic import DictionaryObject
    font = DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                             NameObject("/Subtype"): NameObject("/Type1"),
                             NameObject("/BaseFont"): NameObject("/Helvetica")})
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})
    })
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 12 12 Td (Example text) Tj ET")
    page[NameObject("/Contents")] = stream
    output = BytesIO()
    writer.write(output)
    assert extract_document(output.getvalue(), "application/pdf") == "Example text"


def test_legacy_rating_excluded_from_active_summaries():
    import asyncio
    from app.models.schemas import AnalysisMetadata
    from app.services.summarization.context import AnalysisContext
    from app.services.summarization.template_provider import TemplateProvider
    context = AnalysisContext.from_pipeline(
        extracted_text=None, metadata=AnalysisMetadata(), anomalies=[],
        authenticity_score=71, classifications=[]
    )
    assert "authenticity_score" not in context.to_prompt_payload()
    summary = asyncio.run(TemplateProvider().summarize(context)).summary
    assert "71/100" not in summary
    assert "independent review" in summary
