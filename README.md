# Hệ thống trạm sạc xe điện

## Chạy bản P1 và P2

Cài Docker Desktop và mở Docker trước khi chạy.

```powershell
git clone --branch develop https://github.com/Tyone37/Charging-station.git
cd Charging-station
# Để chạy bản sửa trước khi tích hợp vào develop
git switch fix/soa-reliability-and-review
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
git rev-parse HEAD
docker compose up -d --build --wait
```

Mở **http://localhost:3000**. Lần build đầu tải thư viện Node/Java và image MySQL, nên cần kết nối Internet. Đổi `WEB_PORT` hoặc `MYSQL_PORT` trong `.env` nếu trùng cổng. Dừng bằng `docker compose down` để giữ dữ liệu.

| Tài khoản   | Mật khẩu mẫu     | Quyền                                                  |
| ----------- | ---------------- | ------------------------------------------------------ |
| `customer1` | `Demo123!`       | Khách thứ nhất                                         |
| `customer2` | `Demo123!`       | Khách thứ hai, dùng thử tranh lịch                     |
| `manager`   | `Demo123!`       | Quản lý trạm `station-1`                               |
| `admin`     | `Demo123!`       | Quản trị tài khoản, cấp quyền theo trạm và xem nhật ký |

Quản trị viên được tạo lần đầu từ `ADMIN_IDENTIFIER`, `ADMIN_PASSWORD`, `ADMIN_AUDIT_READ` trong `.env`. Đổi cấu hình sau đó không ghi đè tài khoản đã có. Với checkout cũ, bổ sung các biến ADMIN và `RECEIPT_HMAC_KEY`/`RECEIPT_HMAC_KEY_ID` từ mẫu mới; giữ khóa receipt cũ khi còn biên nhận cần đọc. Không ghi mật khẩu hoặc khóa triển khai thật vào Git.

Với volume mới, `station-1` là VF988 Quy Nhơn Nam (13.7559, 109.2155), `station-2` ở Thủ Đức. Volume cũ có thể còn Trạm Quận 1. Xem mã trạm, tọa độ và quyền đã lưu trước khi chạy. Mật khẩu trong bảng chỉ áp dụng cho mẫu khởi tạo mới. Không nhập lại SQL hoặc xóa volume để đồng bộ với hướng dẫn cũ.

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
simulators/payment/        Nguồn kết quả thanh toán mô phỏng
tests/end-to-end/          Luồng xuyên dịch vụ
db/bootstrap.sql          Ba lược đồ và tài khoản MySQL
```

Backend dùng Node.js 24 và Java 21. MySQL 8.4 chạy trên một máy chủ với tài khoản riêng cho `identity`, `operations`, `billing`. Các dịch vụ khởi tạo bảng của mình khi chạy. Các cổng nội bộ nằm trong mạng Compose. Gateway, Operations và Billing tìm các dịch vụ nghiệp vụ qua Registry và chuyển danh tính đã xác thực đến nơi sở hữu dữ liệu.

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

Xem [kiến trúc SOA, kịch bản kiểm chứng và hướng dẫn xử lý lỗi](docs/soa-verification.md). Bộ P1, P2 và thử nghiệm chuyển bản sao cần project Docker thử riêng. Chúng thay đổi dữ liệu, điều khiển container và thử khởi động lại dịch vụ. Có thể chạy từ workflow thủ công [SOA E2E](.github/workflows/soa-e2e.yml).
