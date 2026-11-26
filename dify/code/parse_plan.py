# Dify Code node: "Parse Plan"
# Inputs:  plan_text (string) = ผลลัพธ์ของ LLM "Router"
#          query (string)     = sys.query
# Outputs: route, need_doc, need_api, api_backend, api_filters, doc_query (ทั้งหมดเป็น string)
import json

ROUTES = {"document", "api", "hybrid", "abstain"}
BACKENDS = {"calendar", "program", "admission", "internship", "advisor", "contact"}


def main(plan_text: str, query: str) -> dict:
    data = {}
    text = (plan_text or "").strip()
    start, end = text.find("{"), text.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(text[start:end + 1])
        except Exception:
            data = {}
    if not isinstance(data, dict):
        data = {}

    route = data.get("route") if data.get("route") in ROUTES else "document"
    backend = data.get("api_backend") if data.get("api_backend") in BACKENDS else "none"

    # ต้องใช้ API แต่ไม่มี backend ที่ถูกต้อง: ใช้เอกสารแทน
    if route == "api" and backend == "none":
        route = "document"
    if route == "hybrid" and backend == "none":
        route = "document"

    filters = data.get("api_filters")
    if not isinstance(filters, dict):
        filters = {}

    doc_query = str(data.get("doc_query") or query or "").strip()[:300]

    return {
        "route": route,
        "need_doc": "yes" if route in ("document", "hybrid") else "no",
        "need_api": "yes" if route in ("api", "hybrid") else "no",
        "api_backend": backend,
        "api_filters": json.dumps(filters, ensure_ascii=False),
        "doc_query": doc_query,
    }
