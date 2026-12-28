# Hệ thống trạm sạc xe điện

Thanh toán qua [Stripe Checkout ở chế độ thử nghiệm](docs/stripe.md). Chưa có khóa test thì nút thanh toán bị khóa.

## Chạy bản P1 và P2

Cài Docker Desktop và mở Docker trước khi chạy.

```powershell
git clone -b feature/p2-management https://github.com/Tyone37/Charging-station.git
cd Charging-station
Copy-Item .env.example .env
docker compose up -d --build --wait
```

Mở **http://localhost:3000**. Lần build đầu tải thư viện Node/Java và image MySQL, nên cần kết nối Internet. Đổi `WEB_PORT` hoặc `MYSQL_PORT` trong `.env` nếu trùng cổng. Dừng bằng `docker compose down` để giữ dữ liệu.

| Tài khoản   | Mật khẩu mẫu     | Quyền                                                  |
| ----------- | ---------------- | ------------------------------------------------------ |
| `customer1` | `Demo123!`       | Khách thứ nhất                                         |
| `customer2` | `Demo123!`       | Khách thứ hai, dùng thử tranh lịch                     |
| `manager`   | `Demo123!`       | Quản lý trạm `station-1`                               |
| `admin`     | `LocalAdmin123!` | Quản trị tài khoản, cấp quyền theo trạm và xem nhật ký |

Quản trị viên được tạo lần đầu từ `ADMIN_IDENTIFIER`, `ADMIN_PASSWORD`, `ADMIN_AUDIT_READ` trong `.env`. Đổi cấu hình sau đó không ghi đè tài khoản đã có. Với checkout cũ, bổ sung các biến ADMIN và `RECEIPT_HMAC_KEY`/`RECEIPT_HMAC_KEY_ID` từ mẫu mới; giữ khóa receipt cũ khi còn biên nhận cần đọc. Không ghi mật khẩu hoặc khóa triển khai thật vào Git.

P2 bổ sung đăng ký khách hàng, quản trị tài khoản/quyền, cấu hình trạm–trụ–cổng, bảo trì/hủy lịch, xử lý sự cố có chứng cứ, tổng đã thu và đối soát thanh toán. Xem [hướng dẫn P2](docs/p2.md) và [kiểm chứng triển khai](docs/p2-verification.md). Nhánh này dùng để review P2 trước khi ghép vào `develop`.

## Thử luồng giao dịch

1. Khách tìm trạm bằng tọa độ mẫu hoặc nhập vị trí, loại cổng và khoảng giờ. Chọn lịch tương lai theo mốc 00/30, từ 30 đến 120 phút và trong 168 giờ tới.
2. Đặt cổng. Khi tới khung giờ đã đặt, xác nhận giá và bắt đầu sạc. Theo dõi số đo rồi dừng sau vài giây.
3. Chờ xác nhận dừng, số đo cuối và bàn giao cổng. Khi có phiếu, thanh toán bằng nguồn mô phỏng và chờ xác minh.
4. Đăng nhập quản lý để thay giá và tra cứu cùng lượt đặt, phiên, phiếu và các lần thử thanh toán.

Nguồn A tích phân công suất, nguồn B phát lại chuỗi số đo thử. Hai nguồn giữ biên nhận riêng trên volume, tự dừng khi hết khung giờ và thử gửi lại sự kiện khi đích tạm ngừng. Công việc lập phiếu và thanh toán được lưu để tiếp tục sau khi khởi động lại dịch vụ. Các trạng thái đang chờ vẫn hiển thị để người dùng tra cứu.

## Cấu trúc và công nghệ

```text
apps/web-gateway/          Express 5 và giao diện HTML/CSS/JavaScript
services/identity/         Express 5, tài khoản và phiên đăng nhập
services/operations/       Express 5, trạm/giá, đặt chỗ và phiên sạc
services/billing/          Spring Boot, phiếu và thanh toán
services/registry/         Spring Boot, đăng ký và tra cứu dịch vụ
simulators/chargers/       Hai thuật toán thiết bị mô phỏng A/B
simulators/payment/        Cổng Stripe Test và dữ liệu giả lập riêng cho kiểm thử
tests/end-to-end/          Luồng xuyên dịch vụ
db/bootstrap.sql          Ba lược đồ và tài khoản MySQL
```

Backend dùng Node.js 24 và Java 21. MySQL 8.4 chạy trên một máy chủ với tài khoản riêng cho `identity`, `operations`, `billing`. Các dịch vụ khởi tạo bảng của mình khi chạy. Các cổng nội bộ nằm trong mạng Compose. Gateway tìm dịch vụ qua Registry và chuyển danh tính đã xác thực đến nơi sở hữu dữ liệu.

### Cân tải Gateway và công suất mô phỏng

Trong **Thống kê → Round Robin**, quản trị viên và tài khoản demo `manager-1` có thể dừng hoặc khởi động thật hai container Identity. Đặt `DEMO_MANAGER_ID=` trong `.env` rồi tạo lại Gateway để chỉ quản trị viên được dùng công tắc. Thay đổi ảnh hưởng tới mọi người dùng. Chờ cả hai báo **Đang chạy** trước khi đổi chiều thử. Nút gửi 10 yêu cầu kiểm tra riêng lượt thử, trong khi biểu đồ vẫn giữ 60 giây lịch sử.

Dịch vụ `identity-control` dùng Docker socket có quyền cao trên máy chủ. Chỉ triển khai cấu hình này trong môi trường demo tin cậy. Dịch vụ tắt mạng, không công bố cổng, nhận lệnh qua Unix socket nội bộ và chỉ chấp nhận hai container Identity thuộc đúng dự án Compose. Gateway không gắn Docker socket. Nếu cả hai container bị dừng từ bên ngoài, khôi phục bằng `docker compose start identity identity-replica`.

Gateway luân phiên các URL khác nhau theo từng dịch vụ trong Registry. Danh sách được lưu tối đa 5 giây. Compose chạy `identity` và `identity-replica` dùng chung cơ sở dữ liệu và phiên đăng nhập. Operations và Billing mỗi dịch vụ có một bản chạy. Khi gặp lỗi kết nối hoặc HTTP 502/503/504, Gateway có thể thử lại GET một lần ở địa chỉ khác. Gateway không tự gửi lại POST.

Operations chốt phương án phân bổ cho từng khoảng 3 giây trong MySQL. Hai nguồn A/B đọc cùng phương án qua phản hồi device-bindings đã ký, cập nhật mỗi giây. Công suất được chia đều giữa các trụ có phiên, rồi chia giữa các cổng trong trụ, ưu tiên đáp ứng nhu cầu nhỏ và chia lại phần dư. Nhu cầu mỗi xe tối đa 3,6 kW và không vượt định mức cổng. Mỗi nguồn chỉ cộng điện năng trong khoảng phân bổ hợp lệ. Khi mất kết nối và hết hạn phân bổ, công suất mô phỏng về 0. Phiên mới hoặc thay đổi tải có thể cần tới 6 giây để có hiệu lực, cộng thời gian cập nhật số đo.

Trong **Thống kê**, chọn **Làm mới thống kê** để xem giới hạn, phần phân bổ A/B và phần dành cho ESP. Các số này là công suất kế hoạch tại thời điểm cập nhật. Chỉ số hiệu suất theo thời gian được tính riêng.

Mặc định mỗi trạm có 6.000 W cho A/B cộng phần dành riêng cho các cổng ESP (ít nhất 7.000 W mỗi cổng, kể cả khi rảnh). ESP32 chỉ mô phỏng bằng LED ở công suất cố định. Hệ thống không điều khiển điện lưới hay bộ sạc thật.

Ví dụ cấu hình trong `.env` để đặt ngân sách A/B mặc định và ghi đè **tổng** công suất từng trạm bằng watt

```dotenv
STATION_POWER_W=6000
STATION_LIMITS_W='{"station-1":13000,"station-3":5000}'
```

Đặt giới hạn tổng cao hơn phần dành riêng cho ESP để còn công suất cấp cho A/B. Sau khi đổi cấu hình, chạy `docker compose up -d --no-deps operations` khi trạm không có phiên và chờ các khoảng phân bổ đã chốt hết hạn.

Các mật khẩu và khóa trong `.env.example` dùng cho demo cục bộ. `.env` được Git bỏ qua. Chỉ Gateway tại `127.0.0.1:3000` và MySQL tại `127.0.0.1:3307` được công bố ra máy chủ.

## Kiểm thử

Có thể chạy kiểm thử thành phần bằng Node.js 24 và Java 21 sau khi cài dependency tương ứng.

```sh
npm ci --prefix services/identity
npm test --prefix services/identity
npm ci --prefix services/operations
npm test --prefix services/operations
npm ci --prefix apps/web-gateway
npm test --prefix apps/web-gateway
npm ci --prefix simulators
npm test --prefix simulators
```

Trong mỗi thư mục Java, chạy `./mvnw verify` trên Linux/macOS hoặc `.\mvnw.cmd verify` trên Windows.

Chạy kiểm thử xuyên dịch vụ từ thư mục gốc sau khi Compose sẵn sàng.

```powershell
$env:RUN_E2E="1"
node --test tests/end-to-end/p1.test.mjs
node --test tests/end-to-end/p2.test.mjs
node --test tests/end-to-end/roles.test.mjs
```

Bộ E2E dùng các tài khoản mẫu và tạo dữ liệu thử. Nó chỉnh giờ bắt đầu của lượt đặt thử trong MySQL để kiểm tra START ngay, khởi động lại Vận hành và tạm dừng/khởi động Thu phí để kiểm tra phục hồi. Chạy trên môi trường demo/kiểm thử của nhóm. Mọi ca đều truy cập nghiệp vụ qua Gateway.

## Làm việc nhóm và CI/CD

Đọc [phân công đợt 1](docs/dot-1.md) và [quy ước đóng góp](CONTRIBUTING.md). Mỗi nhánh chức năng xuất phát từ bản P1 chung đã tích hợp, để thành viên tiếp tục phát triển đúng phần được giao.

GitHub Actions chạy **Verify** trên mọi PR, kể cả PR phụ thuộc nhánh P1, và push vào `develop`, `main`. Pipeline dùng MySQL 8.4 cho kiểm thử giao dịch và nâng cấp dữ liệu, chạy Node/Maven, build Compose rồi chạy E2E P1 và P2 tuần tự. Khi push vào `main` vượt qua Verify, **Package source** đóng gói đúng commit thành `.tar.gz` kèm checksum SHA-256. Tải trong **Actions → CI and delivery → Artifacts**, lưu 30 ngày.

### GPS điện thoại qua QR

Chạy `docker compose --profile gps up -d --build` để bật Cloudflare Quick Tunnel cùng ứng dụng. Khi chỉ cần bật lại tunnel, chạy `docker compose --profile gps up -d gps-tunnel`. Tắt bằng `docker compose --profile gps stop gps-tunnel`.

Trong Tìm trạm sạc, chọn GPS điện thoại. Quét mã bằng camera, mở bằng Chrome hoặc Safari, cho phép định vị và gửi một lần. Mỗi QR có hiệu lực 120 giây. Khi tunnel khởi động lại, mở lại hộp thoại để lấy mã mới.

Chỉ trang gửi vị trí và POST /position trên cổng nội bộ 3011 được đưa qua Cloudflare. Cloudflare xử lý tọa độ khi chuyển tiếp HTTPS. Không chia sẻ ảnh mã QR. Gateway giữ phiên ghép đôi trong RAM, xóa khi nhận, hủy hoặc hết hạn. Sau khi nhận, ứng dụng dùng luồng tìm trạm và tra địa chỉ hiện có. Cấu hình dành cho một gateway chạy cục bộ.
