// แทนที่ดัชนีค้นหา handbook_chunks ทั้งหมดด้วยการเรียกฐานข้อมูลครั้งเดียว (ฟังก์ชัน replace_handbook_chunks)
// ลบของเก่าและใส่ของใหม่ใน transaction เดียว ถ้าพลาดกลางทาง ดัชนีเดิมยังอยู่ แชทบอทค้นได้ตามปกติ
import { adminRequest } from '../api/_lib/supabase.js';

export async function replaceChunks(rows, request = adminRequest) {
  if (!rows.length) throw new Error('ไม่มีหัวข้อให้บันทึก หยุดไว้ก่อนเพื่อไม่ให้ดัชนีค้นหาว่าง');
  let out;
  try {
    out = await request('rpc/replace_handbook_chunks', { method: 'POST', body: { p_chunks: rows } });
  } catch (err) {
    if (/PGRST202|404/.test(err.message)) {
      throw new Error('ฐานข้อมูลยังไม่มีฟังก์ชัน replace_handbook_chunks ให้รัน supabase/handbook.sql ใน SQL Editor ก่อน');
    }
    throw err;
  }
  return Number(out);
}
