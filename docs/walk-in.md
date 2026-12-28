# Đặt trước và sạc ngay

Khách chọn cổng rồi chọn Đặt trước hoặc Sạc ngay. Đặt trước giữ quy tắc 30–120 phút theo mốc 00/30. Sạc ngay không yêu cầu chờ đến mốc nửa giờ.

## Sạc ngay

- GET /api/v1/ports/:id/walk-in-quote trả giá và thời hạn, chưa giữ cổng.
- POST /api/v1/bookings với mode NOW, portId, acceptedEndAt và acceptedTariffVersion xác nhận giá và thời hạn.
- Tối thiểu còn 10 phút sử dụng, tối đa 120 phút, dành 5 phút trước lịch tiếp theo để bàn giao.
- Thời gian sạc bắt đầu khi thiết bị xác nhận START. Thời hạn kết thúc đã xác nhận được giữ nguyên.
- Nếu lịch thay đổi làm thời hạn ngắn hơn, khách phải lấy lại báo giá và xác nhận.
- Chỉ khách hàng được sử dụng API. Cổng phải hoạt động, trực tuyến, đã bàn giao và trong giờ mở cửa.

## Chống trùng lịch

Đặt trước và sạc ngay cùng khóa khách hàng, trạm và cổng trong giao dịch MySQL. Các slot nửa giờ được giữ với khóa UNIQUE cho cổng và khách hàng. Phiên sạc ngay có thể giữ trọn slot chứa thời điểm bắt đầu/kết thúc để bảo vệ tranh chấp đồng thời.

Tạo booking và chấp nhận START nằm trong cùng giao dịch. Giá cũ, lịch xung đột hoặc lỗi START làm rollback booking. Idempotency-Key giúp phát lại yêu cầu mà không tạo thêm phiên.

Lệnh START mang stopAt. Thiết bị giả lập và worker Operations xử lý thời hạn tự dừng. Cổng chỉ được bàn giao sau khi có chứng cứ kết thúc và bàn giao từ thiết bị, do đó khoảng đệm 5 phút không thay thế kiểm tra trạng thái vật lý.

## Kiểm thử

Bài kiểm thử tests/end-to-end/walk-in.test.mjs cần môi trường Docker riêng và RUN_E2E=1. Bài có điều chỉnh dữ liệu thời hạn của phiên thử để xác minh tự dừng. Không chạy trên dữ liệu đang sử dụng.
