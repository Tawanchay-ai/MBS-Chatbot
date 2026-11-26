# Dify Code node: "Build API URL"
# Inputs:  api_backend (string), api_filters (string, JSON)
# Outputs: path (string)  เช่น "academic_calendar?semester=eq.2&order=start_date.asc&limit=5"
#          table (string)
# ใช้เฉพาะตารางและคอลัมน์ที่อนุญาตไว้ด้านล่าง เพื่อไม่ให้ LLM สร้าง query อื่นได้
import json
from urllib.parse import quote

BACKENDS = {
    # backend: (ตาราง, {คอลัมน์: วิธีกรอง}, การเรียงลำดับ)
    "calendar": ("academic_calendar", {"academic_year": "eq", "semester": "eq", "event": "ilike"}, "start_date.asc"),
    "program": ("programs", {"major_name": "ilike", "major_code": "eq"}, "major_name.asc"),
    "admission": ("admissions", {"round_name": "ilike", "academic_year": "eq"}, "open_date.asc"),
    "internship": ("internships", {"type": "ilike"}, "type.asc"),
    "advisor": ("advisors", {"major_name": "ilike", "year_level": "eq"}, "year_level.asc"),
    "contact": ("contacts", {"unit": "ilike"}, "unit.asc"),
}


def main(api_backend: str, api_filters: str) -> dict:
    if api_backend not in BACKENDS:
        return {"path": "contacts?limit=0", "table": "none"}

    table, allowed, order = BACKENDS[api_backend]
    try:
        filters = json.loads(api_filters or "{}")
    except Exception:
        filters = {}
    if not isinstance(filters, dict):
        filters = {}

    parts = []
    for column, op in allowed.items():
        value = filters.get(column)
        if value is None or str(value).strip() == "":
            continue
        value = str(value).strip()[:60]
        if op == "eq":
            parts.append(f"{column}=eq.{quote(value, safe='')}")
        else:
            cleaned = value.replace("*", "").replace(",", " ").replace("(", " ").replace(")", " ")
            parts.append(f"{column}=ilike.{quote('*' + cleaned + '*', safe='*')}")

    parts.append(f"order={order}")
    parts.append("limit=5")
    return {"path": f"{table}?" + "&".join(parts), "table": table}
