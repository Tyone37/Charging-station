# Bàn giao TrạmSạc · Charging-station

Cập nhật lúc 02:18 ngày 26/12/2026, giờ Việt Nam (UTC+7). Đây là ảnh chụp trạng thái lúc bàn giao. Khi tiếp tục, kiểm tra lại hệ thống đang chạy trước khi thao tác.

## Cập nhật sau bàn giao · RFID

Mỗi tài khoản có tối đa một thẻ RFID cấp sẵn, mỗi thẻ chỉ thuộc một tài khoản. Không còn API hoặc nút tự gán/đổi thẻ. Với ESP32, xác nhận giá trên web cho Sạc ngay hoặc Đặt trước chỉ giữ cổng (AWAITING_RFID). Web và LCD đếm ngược 30 giây. Chỉ khi đúng thẻ mới tạo START. Sai thẻ không gia hạn. Hết hạn hoặc gặp lỗi thì nhả cổng, hủy lượt NOW hoặc giữ lịch đặt trước để xác nhận lại trên web. Quét trực tiếp cho lịch hợp lệ chưa hết hạn xác thực và dừng phiên của chính chủ vẫn hoạt động.

Đã nạp firmware và chạy lại gateway, operations. Thử trên board với customer1, phiên 68af0a46-d1f4-46ba-9bc8-18b6e2e755da đã hoàn tất. Các mốc bên dưới là trạng thái trước thay đổi RFID.

## Thanh toán Stripe Test

Xem docs/stripe.md. Payment nhận webhook tại /webhooks/stripe trên cổng 4004 và truy vấn lại Checkout Session. Billing chỉ nhận kết quả có chữ ký. Không dùng tiền thật.

## Đọc nhanh

- Dự án môn Kiến trúc hướng dịch vụ. Thư mục Windows D:\KY_1_NAM_4\Kiến trúc HDV\Duan\Charging-station. PowerShell, Docker Compose, PlatformIO. Nhánh refactor/giaodien. Trước khi tạo file này có 75 mục Git thay đổi hoặc chưa theo dõi. Giữ nguyên công việc đang có, kể cả file chưa commit. Không reset Git, xóa volume, sửa checksum migration đã chạy hoặc ghi đè cấu hình riêng.
- App http://localhost:3000. Tài khoản mẫu chọn trên màn đăng nhập. Trao đổi bằng tiếng Việt. Người dùng thường muốn sửa trực tiếp, chạy lại và kiểm thử. Báo rõ phần đã thử thật, phần mô phỏng và phần còn thiếu. Không tự tạo phiên, thanh toán hay mở khóa sự cố chỉ để đọc bàn giao.
- Đã hoàn tất yêu cầu mới nhất là hiển thị công suất, điện năng ước tính và phí tạm tính trên LCD trong lúc sạc. Firmware đã nạp. Không có yêu cầu code nào khác đang chờ.
- Một ESP32-S3 thật điều khiển **một cổng**. Đầu ra GPIO 5 chỉ bật LED thử. Công suất 7 kW là mô phỏng được người dùng chọn. Chưa có công tơ, đo dòng, đo áp hoặc bộ sạc xe thật. Không dùng cho điện lưới, tải công suất hay thu tiền thật.

## Trạng thái đã kiểm tra

- 11 container đang chạy. Gateway, identity, operations, MySQL báo healthy. ESP32 gửi telemetry lúc 02:18:10, IDLE, đầu ra tắt, RC522 phản hồi, không báo lửa/ngắn mạch/đầy, fire_open=0. Khi IDLE bản tin vẫn có thể chứa ID phiên trước. Dùng port_hold và charging_session để xác định phiên đang mở.
- Phiên LCD mới nhất 37bdc59e-acc3-4c7a-9ca6-7aaf8fde1dac đã COMPLETED. LED bật 9.078 ms (khoảng 9 giây), 18 Wh, giá 7.100 đ/kWh, hóa đơn thử 128 đ UNPAID. Không tự thanh toán. Phiên thử trước c653196d-e83f-4d6e-aa48-3b9786a25787 đã xác nhận PAID qua cổng thử.
- Thiết bị esp32s3-001 → source esp-demo → port_id esp-demo-01, mã ESP-DEMO-01, Type2, trụ Legacy (station-1-legacy), station-1 Trạm sạc VF988 Quy Nhơn Nam, 29 Trần Văn Ơn, Quy Nhơn Nam, Gia Lai. Tên cổng hiện tại ESP32-S3 · 7 kW (ước tính). Thẻ thử đã liên kết customer1 (customer-1). Dữ liệu gán cổng được tạo trực tiếp trong DB đang dùng. DB mới cần cấp lại theo iot/esp32-s3/README.md và cấu hình thiết bị.

## Kiến trúc và nơi sửa

- compose.yaml là nguồn cấu hình chạy. apps/web-gateway phục vụ web và proxy API, quản lý cookie phiên. Giao diện JS thuần ở public/app.js, public/p2 và các file CSS, API allowlist ở src/app.js, PDF ở src/invoice-pdf.js.
- services/identity quản lý tài khoản và đăng nhập. services/registry đăng ký dịch vụ. services/operations xử lý trạm, trụ, cổng, lịch, phiên, giá, telemetry, sự cố, thông báo, bảo trì. services/billing xử lý hóa đơn. MySQL lưu dữ liệu, thời gian DB theo UTC.
- simulators cung cấp chargers-a, chargers-b và adapter thanh toán Stripe Test. A/B là các nguồn mô phỏng nhiều cổng, không phải tên 2 trạm. Giao diện mô phỏng và cân bằng tải đã bỏ. Không xóa dịch vụ nền mà các cổng ảo còn dùng.
- ESP32 → HTTPS cổng 8443 → iot/adapter.mjs → operations. Board chủ động POST /devices/:id/exchange JSON qua Wi-Fi, nhận lệnh từ phản hồi. Cấu hình hiện tại dùng LAN, chưa phải triển khai IoT qua Internet. gps-tunnel Cloudflare chỉ phục vụ đồng bộ GPS điện thoại, không dùng cho ESP32 hay mở toàn bộ app.
- operations/src/iot.js xác thực thiết bị, lưu telemetry, sự cố. demo.js xử lý RFID, lệnh, ước tính Wh. operations.js xử lý đặt lịch, start/stop, giá, espMonitor. events.js kiểm tra bằng chứng, bàn giao, chốt phiên và phát SessionFinalized.v1 cho billing. workers.js xử lý nền. app.js khai báo API. Tên demo/esp-demo được giữ cho tương thích dữ liệu.
- GET /api/v1/iot/monitor cho admin toàn hệ thống và quản lý theo station_grant đang bật. Khách hàng gọi trả 403. GET /api/v1/iot/output/:id cho trạng thái cổng. Đã bỏ API ghép thẻ. Không đưa UID thẻ, token, mật khẩu hay khóa TLS vào chat hoặc Git.

## Nghiệp vụ cần giữ

- Khách hàng tìm trạm, đặt trước hoặc sạc ngay qua thanh trượt. Chỉ hiện ngày giờ khi đặt trước, cả ngoài tìm kiếm lẫn popup. Đặt trước theo mốc 00/30 phút, 30–120 phút, tối đa 7 ngày. Sạc ngay kiểm tra cổng trống, giới hạn giờ kết thúc theo lượt kế tiếp và khoảng bàn giao 5 phút. Khách hàng không được tạo trạm.
- App có thể bắt đầu/dừng phiên. Quét RFID cùng chủ phiên đang sạc sẽ yêu cầu dừng. Thẻ có lịch đúng cổng được bắt đầu sớm tối đa 10 phút nếu phù hợp giờ mở cửa, không trùng lịch, cổng sẵn sàng, không có phiên khác. Quy tắc sớm chỉ áp dụng RFID ESP32. Giữ giờ kết thúc ban đầu. Nếu phải chờ, LCD báo giờ đặt và số phút. Không dùng RFID để thanh toán.
- Phiên mới lấy giá chốt lúc START. Điện năng ước tính Wh = round(min(elapsedMs, limitMs) × 7000 / 3600000). Tiền VND = round(Wh × đơn giá / 1000). Firmware tính từ thời gian bật LED, backend chốt bằng dữ liệu lúc dừng. Không cộng dồn các bản tin tổng Wh. Các phiên cũ snapshot 1 W vẫn miễn phí. Phiên mới 7000 W qua luồng hóa đơn, Stripe Test và PDF. Không coi các khoản thử là doanh thu thực.
- Tab ESP32 cho quản lý/admin cập nhật mỗi 3 giây, mất kết nối khi thiếu telemetry 15 giây. Có trạng thái phiên, giá, Wh, phí, mức logic, lửa, đầy, ngắn mạch mô phỏng, cảm ứng, RC522. Khách hàng xem Theo dõi đầu ra ở popup cổng và chi tiết phiên.
- Bản đồ Leaflet, vệ tinh/đường phố, mở toàn màn hình, tự cân popup, chú giải, tuyến đường lái xe OSRM, trụ gần nhất theo đường lái xe, thời gian và thoát chỉ đường. GPS Windows từng sai cả Google Maps. Có xác nhận vị trí, ghim thủ công, nhập địa chỉ và quét QR đồng bộ GPS điện thoại qua HTTPS. Giao diện Việt, Manrope xanh teal, sáng/tối, icon 3D mềm, kiểm tra cả mobile.

## Phần cứng và firmware

- iot/esp32-s3/src/main.cpp, include/config.h, platformio.ini, README.md. Board ESP32-S3 16 MB, USB CH343, COM15 tại lúc bàn giao. LCD I2C 16×2 0x27 SDA 8 SCL 9. Cảm ứng SIG 6. Lửa 7 active LOW. RC522 SDA/SS 10, MOSI 11, SCK 12, MISO 13, RST 14, IRQ bỏ trống, nguồn 3,3 V. LED xanh/vàng/đỏ 15/16/17. Còi chủ động 18. LED đầu ra 5 qua điện trở. FULL 4 và mô phỏng ngắn mạch 21 là chân tín hiệu kéo xuống GND. Không chập nguồn, không thử bằng lửa thật.
- Chờ hiển thị ngày giờ và Moi ban quet the (vừa 16 ký tự). Khi sạc trang đầu hiển thị 7kW ~   0.017kWh và Tam:     121 VND, cập nhật mỗi giây. Chạm lần 1 xem mã và thời lượng, lần 2 đến trang giữ 1,5 giây yêu cầu dừng, lần 3 xem GPIO. Thiếu dữ liệu giá thì hiện thời gian. START trả powerW, priceVndPerKwh và limitMs.
- Đọc thẻ bíp ngay, chặn quét lặp 1,8 giây, gửi ngay thay vì đợi poll. Hai bíp ngắn bắt đầu, ngắn dài khi dừng, hai ngắn một dài khi đầy, ba ngắn khi liên kết, một dài khi từ chối. Cảnh báo ưu tiên 5 bíp. Đã từng có lần mạng phản hồi hơn 2 giây.
- Lửa hoặc mô phỏng ngắn mạch ngắt đầu ra tại chỗ, khóa lỗi lưu NVS, báo LCD/LED/còi. Backend tạo bảo trì và báo admin, quản lý trạm, thêm khách nếu đang sạc. Mất liên lạc quá 15 giây thì dừng tại chỗ. Chỉ phục hồi sau khi xác minh an toàn qua Bảo trì, tín hiệu lỗi phải hết ít nhất 5 giây. Không tự tiếp tục phiên cũ.

## Chạy và kiểm thử

Từ thư mục gốc PowerShell:

    git status --short
    docker compose ps
    docker compose --profile iot --profile gps up -d --build
    node --test apps/web-gateway/test/*.test.js services/operations/test/*.test.js

Chỉ chạy lệnh up khi cần khởi động hoặc build. Khi chỉ đổi web/backend có thể dùng docker compose up -d --no-deps --build operations gateway. Kiểm tra phiên trước khi khởi động lại dịch vụ hoặc nạp board. Không dùng down -v.

- .env, iot/.local, include/secrets.h và include/ca.h chứa cấu hình riêng. IP LAN từng dùng 192.168.31.124, cần kiểm tra lại khi đổi mạng cùng SAN chứng chỉ, địa chỉ adapter, tường lửa. Không tắt xác minh TLS.
- PlatformIO từng gặp đường dẫn có dấu. Dùng staging có sẵn $env:TEMP\tramsac-live-01, đồng bộ src, include và platformio.ini từ repo trước khi build. Kiểm tra cổng COM, không có phiên, đầu ra tắt, đóng serial monitor trước khi upload. Lệnh nạp khi cần: python -m platformio run -d "$env:TEMP\tramsac-live-01" -e esp32-s3 -t upload --upload-port COM15. Không lấy staging làm bản gốc. Bản sao flash ban đầu nằm trong %LOCALAPPDATA%\TramSac-Backup.
- Lần chạy chung gần nhất 69 đạt, 3 bỏ qua. Sau thay đổi LCD chạy riêng operations 28 đạt, 3 bỏ qua. Đã kiểm tra quản lý/admin bằng trình duyệt ở 1366, 390, 320 px. Đã thử board thật với app, thẻ, tín hiệu đầy, ngắn mạch mô phỏng khi sạc, báo lửa lúc rảnh, hóa đơn và thanh toán thử. Kiểm tra LCD qua log serial, chưa xác nhận trực quan từng ký tự. Chưa xác minh hết các ca mất mạng, reboot giữa phiên, nhiều lỗi cùng lúc, cháy khi đang sạc. Nếu cần kiểm thử hãy dùng tín hiệu mô phỏng an toàn.
- Các script tạm trong %TEMP% như esp-live.cjs và charging-roles-qa814/board.cjs có thể tạo phiên và bật LED. Đọc trước, không chạy mặc định. Các lệnh trong chat cũ và helper tạm không phải thành phần bắt buộc của repo.
