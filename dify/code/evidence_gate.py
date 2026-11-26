# Dify Code node: "Evidence Gate"
# Inputs:  route (string)              จาก Parse Plan
#          doc_result (array[object])  จาก Variable Aggregator "Docs"
#          api_body (string)           จาก Variable Aggregator "API"
#          api_backend (string)        จาก Parse Plan
#          api_table (string)          จาก Build API URL (หรือ "" ถ้าไม่ได้เรียก)
# Outputs: gate ("pass" | "fail"), gate_text, evidence_text (ส่งให้ LLM), evidence_json (ส่งให้หน้าเว็บ)
import json

MIN_DOC_SCORE = 0.45   # ชิ้นเอกสารที่คะแนนต่ำกว่านี้ไม่นับเป็นหลักฐาน ปรับได้หลังทดสอบ
MAX_DOCS = 4
MAX_ROWS = 5


def _score(meta):
    try:
        return float(meta.get("score"))
    except (TypeError, ValueError):
        return None


def main(route: str, doc_result: list, api_body: str, api_backend: str, api_table: str) -> dict:
    evidence = []
    lines = []

    # ---- หลักฐานจากเอกสาร (Knowledge Retrieval) ----
    for chunk in (doc_result or [])[:MAX_DOCS]:
        if not isinstance(chunk, dict):
            continue
        meta = chunk.get("metadata") or {}
        score = _score(meta)
        if score is not None and score < MIN_DOC_SCORE:
            continue
        content = str(chunk.get("content") or "").strip()
        if not content:
            continue
        ref = f"E{len(evidence) + 1}"
        title = chunk.get("title") or meta.get("document_name") or "คู่มือการเรียน"
        segment = str(meta.get("segment_id") or "")[:8]
        evidence.append({
            "kind": "doc",
            "ref": ref,
            "id": f"DOC-{segment}" if segment else ref,
            "title": title,
            "snip": content[:300],
            "meta": f"คะแนนความเกี่ยวข้อง {score:.2f}" if score is not None else "",
        })
        lines.append(f"[{ref}] (เอกสาร: {title})\n{content}")

    # ---- หลักฐานจากฐานข้อมูล (HTTP Request ไป Supabase) ----
    rows = []
    if api_body:
        try:
            parsed = json.loads(api_body)
            if isinstance(parsed, list):
                rows = [r for r in parsed if isinstance(r, dict)][:MAX_ROWS]
        except Exception:
            rows = []
    for row in rows:
        ref = f"E{len(evidence) + 1}"
        shown = {k: v for k, v in row.items() if k != "id" and v not in (None, "")}
        as_json = json.dumps(shown, ensure_ascii=False, indent=2)
        evidence.append({
            "kind": "api",
            "ref": ref,
            "id": f"API-{api_backend}-{row.get('id', '')}",
            "title": f"ฐานข้อมูล · {api_backend}",
            "json": as_json,
            "meta": f"ตาราง {api_table}",
        })
        lines.append(f"[{ref}] (ฐานข้อมูล {api_table})\n{as_json}")

    has_doc = any(e["kind"] == "doc" for e in evidence)
    has_api = any(e["kind"] == "api" for e in evidence)
    passed = has_doc or has_api

    # เส้นทางที่ใช้จริงหลังตรวจหลักฐาน
    if not passed:
        final_route = "abstain"
    elif has_doc and has_api:
        final_route = "hybrid"
    elif has_doc:
        final_route = "document"
    else:
        final_route = "api"

    if not passed:
        gate_text = "ไม่พบหลักฐานที่เกี่ยวข้อง ระบบจึงงดตอบ"
    elif route == "hybrid" and not (has_doc and has_api):
        gate_text = "พบหลักฐานจากแหล่งเดียว ตอบได้บางส่วน"
    else:
        gate_text = f"พบหลักฐาน {len(evidence)} รายการ"

    backends = (["document"] if has_doc else []) + ([api_backend] if has_api else [])
    payload = {
        "route": final_route,
        "backends": backends,
        "evidence": evidence,
        "gate": {"pass": passed, "text": gate_text},
    }
    return {
        "gate": "pass" if passed else "fail",
        "gate_text": gate_text,
        "evidence_text": "\n\n".join(lines),
        "evidence_json": json.dumps(payload, ensure_ascii=False),
    }
