import { requestDevicePosition, formatAccuracy } from "./location.js";
const secret = location.hash.slice(1);
history.replaceState(null, "", "/");
const locate = document.querySelector("#locate");
const send = document.querySelector("#send");
const status = document.querySelector("#status");
let fix;
if (!secret || !navigator.geolocation) {
  status.textContent = "Hãy quét lại QR và mở bằng Safari hoặc Chrome qua HTTPS.";
  locate.hidden = true;
}
locate.onclick = async () => {
  locate.disabled = true;
  send.hidden = true;
  status.textContent = "Đang lấy vị trí…";
  try {
    fix = await requestDevicePosition();
    const { latitude, longitude, accuracy } = fix.coords;
    status.textContent = latitude.toFixed(6) + ", " + longitude.toFixed(6) +
      " · ±" + formatAccuracy(accuracy) + (accuracy > 50 ? ". Sai số lớn, hãy thử lại ở nơi thoáng." : "");
    send.hidden = false;
  } catch {
    status.textContent = "Chưa lấy được vị trí. Kiểm tra quyền vị trí và thử lại.";
  } finally {
    locate.disabled = false;
    locate.textContent = "Lấy lại vị trí";
  }
};
send.onclick = async () => {
  send.disabled = locate.disabled = true;
  const { latitude, longitude, accuracy } = fix.coords;
  try {
    const r = await fetch("/position", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret, latitude, longitude, accuracy, timestamp: fix.timestamp }) });
    if (r.ok || r.status === 410) {
      status.textContent = r.ok ? "Đã gửi. Bạn có thể đóng trang và xem bản đồ trên laptop." : "Mã đã hết hạn hoặc đã dùng. Hãy tạo mã mới trên laptop.";
      send.hidden = locate.hidden = true;
    } else {
      status.textContent = "Tọa độ đã cũ hoặc giờ thiết bị sai. Kiểm tra đồng hồ và lấy lại vị trí.";
      send.hidden = true;
    }
  } catch { status.textContent = "Mất kết nối. Hãy thử gửi lại."; }
  finally { send.disabled = locate.disabled = false; }
};
