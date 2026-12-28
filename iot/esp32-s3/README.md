# ESP32-S3 · Cổng LED demo

Cổng esp-demo-01 thuộc station-1 (VF988 Quy Nhơn Nam). Board esp32s3-001 dùng nguồn LED thử 3,3 V qua điện trở. Không dùng cho tải công suất hoặc sạc pin. Cổng chỉ xác nhận bật/tắt logic, không có đo dòng hoặc phản hồi tiếp điểm. Phiên mới sử dụng công suất mô phỏng 7 kW để phát hóa đơn và thanh toán thử theo đơn giá trạm. Điện năng ước tính bằng 7.000 W nhân thời gian bật GPIO (ms), chia 3.600.000 và làm tròn đến Wh. Không thu tiền thật. Phiên cũ có công suất lưu 1 W vẫn miễn phí.

## Chạy lại trên máy hiện tại

    docker compose --profile iot up -d --build

Cổng HTTPS 8443 chuyển riêng POST /devices/{id}/exchange đến Operations. Cấu hình cục bộ trong .env (IOT_DEVICES_JSON), iot/.local (TLS), include/secrets.h và include/ca.h không đưa vào Git. Giữ IP LAN 192.168.31.124 cho laptop. Khi đổi IP cần cấp lại chứng chỉ và cập nhật ADAPTER_URL, CA rồi nạp lại. Build PlatformIO môi trường esp32-s3 ở đường dẫn không dấu. Môi trường diagnostic chỉ dùng kiểm tra linh kiện.

Cơ sở dữ liệu mới cần gán port_id esp-demo-01 cho source_id esp-demo, device_id esp32s3-001, station_id station-1, pillar_id station-1-legacy và rated_power_w 7000. Cấu hình thiết bị là JSON ánh xạ deviceId sang token ngẫu nhiên, portId và adminAccountIds. Quản lý nhận cảnh báo theo station_grant đang bật.

## Thao tác

- Khách mở VF988, chọn ESP32-S3 · Demo. Chọn Sạc ngay rồi Bắt đầu thử LED, hoặc đặt trước và bắt đầu trong khung giờ.
- Mỗi tài khoản có tối đa một thẻ RFID cấp sẵn, mỗi thẻ chỉ thuộc một tài khoản. Không còn API hoặc nút tự gán/đổi thẻ. Với ESP32, xác nhận giá trên web cho Sạc ngay hoặc Đặt trước chỉ giữ cổng (AWAITING_RFID). Web và LCD đếm ngược 30 giây. Chỉ khi đúng thẻ mới tạo START. Sai thẻ không gia hạn. Hết hạn hoặc gặp lỗi thì nhả cổng, hủy lượt NOW hoặc giữ lịch đặt trước để xác nhận lại trên web. Quét trực tiếp cho lịch hợp lệ chưa hết hạn xác thực và dừng phiên của chính chủ vẫn hoạt động.
- Khi đang sạc, chạm ngắn chuyển màn hình. Giữ 1,5 giây ở màn hình dừng để gửi yêu cầu. App cũng có nút yêu cầu dừng.
- GPIO 4 xuống GND báo đầy, GPIO 21 xuống GND mô phỏng ngắn mạch. Không chập dây nguồn. GPIO 7 nhận tín hiệu cảm biến lửa active LOW. LED xanh/vàng/đỏ trên 15/16/17, còi 18, đầu ra LED 5. LCD 0x27 SDA 8 SCL 9, SIG cảm ứng 6. RC522 SS 10 MOSI 11 SCK 12 MISO 13 RST 14.
- Cảnh báo khóa cổng, ngắt đầu ra và tạo phiếu. Sau khi kiểm tra và xử lý nguyên nhân, quản lý chọn phục hồi tại Bảo trì. Thiết bị yêu cầu tín hiệu lỗi hết ít nhất 5 giây. Không tự tiếp tục phiên cũ.
- Khi mất liên lạc hơn 15 giây, thiết bị dừng tại chỗ. Sự kiện thường xếp hàng RAM, cờ lỗi lưu NVS. Kiểm tra đối soát khi board khởi động lại giữa lệnh. Không dùng mô hình này làm thiết bị bảo vệ thực tế.

### Tín hiệu còi

Một bíp ngắn xác nhận đầu đọc nhận thẻ. Rút thẻ và chờ ít nhất 1,8 giây trước lần quét tiếp theo. Xem LCD để biết kết quả xác thực.

- Hai bíp ngắn khi bắt đầu cấp điện cho LED demo.
- Một bíp ngắn rồi một bíp dài khi dừng.
- Hai bíp ngắn rồi một bíp dài khi đầy.
- Một bíp dài khi thẻ bị từ chối, thiếu lịch hoặc lỗi gửi thẻ.
- Năm bíp ưu tiên khi báo cháy hoặc mô phỏng ngắn mạch.

### Theo dõi
Tab ESP32 dành cho admin và quản lý có quyền tại trạm. Web lấy trạng thái mỗi 3 giây qua GET /api/v1/iot/monitor. Sau 15 giây thiếu telemetry, các giá trị tức thời bị ẩn. Cảm ứng và lần đọc thẻ gần đây được giữ chỉ báo trong 6 giây. Không gửi UID thẻ lên màn hình.

### LCD khi sạc

Trang đầu cập nhật mỗi giây. Dòng trên hiển thị công suất mô phỏng và điện năng ước tính (~). Dòng dưới là phí tạm tính VND theo giá chốt lúc bắt đầu. Nếu thiếu dữ liệu giá hoặc công suất, màn hình chuyển về bộ đếm thời gian. Chạm một lần để xem mã phiên và thời gian, lần thứ hai để tới trang giữ 1,5 giây yêu cầu dừng, lần thứ ba để xem mức logic GPIO 5.
