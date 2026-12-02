export function sessionControls(session) {
  const canRequestStop = session.canRequestStop === true;
  let notice = null;
  if (["STOP_PENDING", "VERIFY_PENDING"].includes(session.status)) {
    if (session.endedAt) {
      notice =
        "Thiết bị đã xác nhận dừng sạc. Hệ thống đang chờ đủ số đo cuối và bằng chứng bàn giao cổng.";
    } else if (session.stopRequested === true) {
      notice =
        "Yêu cầu dừng sạc đã được tiếp nhận. Hệ thống đang chờ thiết bị xác nhận dừng và số đo cuối; không cần gửi yêu cầu mới.";
    } else if (!session.startedAt) {
      notice =
        "Hệ thống đang xác minh thiết bị đã bắt đầu sạc. Vui lòng theo dõi trạng thái cập nhật.";
    } else if (canRequestStop) {
      notice =
        "Số đo đang được xác minh nên chưa thể chốt kết quả. Bạn vẫn có thể yêu cầu dừng sạc.";
    } else {
      notice =
        "Phiên sạc đang được xác minh. Vui lòng theo dõi trạng thái cập nhật.";
    }
  }
  return { canRequestStop, notice };
}
