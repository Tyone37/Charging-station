# Vận hành và kiểm chứng SOA

Báo cáo gốc đối chiếu `5698cb6`. Nhánh `fix/soa-reliability-and-review` đã tích hợp `develop` tại `af12006`, gồm lịch sử giá. Ghi lại `git rev-parse HEAD` khi chạy. [Bản ghi P2 trước đây](p2-verification.md) mô tả lần tích hợp cũ. Với dữ liệu mới, dùng ID trạm và cấu hình khởi tạo trong [README](../README.md).

## Ranh giới dịch vụ

```mermaid
flowchart LR
  UI[Web] --> G[Gateway]
  G --> I[Identity]
  G --> O[Operations]
  G --> B[Billing]
  O -->|Kiểm tra tài khoản nhận quyền| I
  B -->|Quyền theo trạm| O
  O -.->|SessionFinalized.v1| B
  O -.->|START, STOP| D[Thiết bị A và B]
  D -->|Sự kiện, cấu hình| O
  B -.->|Thanh toán và tra cứu| P[Mô phỏng thanh toán]
  P -->|Kết quả| B
  G --> R[Registry]
  I --> R
  O --> R
  B --> R
  I --> ID[(identity)]
  O --> OD[(operations)]
  B --> BD[(billing)]
```

Các mũi tên đứt biểu diễn công việc có thể giao lại qua HTTP. Operations khóa khách, trạm, cổng và lịch khi START, kiểm tra giá rồi ghi phiên, giữ cổng và tạo lệnh trong cùng giao dịch. Quy tắc sẵn sàng dùng chung cho tìm, xem trạm, đặt và START. Tìm kiếm đọc theo vùng vĩ độ rồi tính khoảng cách. Đặt và START đọc lại dữ liệu trong giao dịch.

Operations ghi bản chốt và outbox cùng lúc. Giao lệnh, lập phiếu, quét hạn, sự cố và bảo trì có lịch riêng. Mỗi lượt giao dùng lease, mỗi lần thử lập phiếu giữ nguyên event ID và nội dung. Billing sở hữu phiếu, bằng chứng và khoản thu, kiểm tra quyền trạm trực tiếp với Operations. Gateway chỉ ghép các kết quả đã kiểm tra quyền. Lỗi Billing có thể làm phiếu xuất hiện muộn, trong khi việc bàn giao vẫn dựa vào thiết bị.

## Đăng ký và phục hồi

- Trong Compose, mỗi bản sao công bố IP nội bộ và ID riêng. Ba dịch vụ nghiệp vụ kiểm tra kết nối DB trước khi gia hạn. Gateway `/health` tổng hợp cả ba. Đăng ký lại sau khi Registry mất dữ liệu có thể mất một chu kỳ heartbeat (mặc định 10 giây).
- Registry chỉ trả bản ghi còn hạn (TTL mặc định 30 giây). Gateway và Operations dùng [client chung](../shared/discovery.mjs) với cache tối đa 5 giây, giới hạn theo hạn đăng ký. Khi lỗi mạng hoặc 5xx, client bỏ qua đích lỗi trong phần đời còn lại của cache. Tối đa hai đích cho yêu cầu được phép thử lại. Đăng nhập, lỗi 4xx và thao tác ghi thiếu khóa chống lặp không được phát lại. Billing đọc quyền qua Registry khi có cấu hình. Thiếu nguồn kiểm tra quyền sẽ chặn truy cập.
- `REGISTRY_IDENTITY_KEY`, `REGISTRY_OPERATIONS_KEY` và `REGISTRY_BILLING_KEY` là khóa đăng ký riêng. Đổi giá trị demo khi triển khai. Khóa nguồn thanh toán chỉ được cấp cho Billing và nguồn thanh toán. Khóa A/B giới hạn trong Operations và mô phỏng tương ứng.
- `restart: unless-stopped` khởi động lại tiến trình đã thoát. Container bị treo có thể vẫn cần can thiệp. Ba schema nằm trên một MySQL, Registry lưu trong RAM, Gateway chỉ có một bản sao. Hai nguồn sạc dùng chung bộ mô phỏng với thuật toán khác nhau. Kiểm thử dưới đây chưa xác nhận HA toàn hệ thống, tải sản xuất hoặc thiết bị thật.

## Xử lý sự cố

1. Khi nhận `DEVICE_FAULT`, cổng đang phục vụ chuyển sang `FAULT`. Kiểm tra thiết bị, đối chiếu chứng cứ, giải quyết các sự cố mở rồi kích hoạt lại cổng với phiên bản hiện tại và tín hiệu mới. STOP, bàn giao và heartbeat riêng lẻ không khôi phục quyền đặt. Migration 005 cũng đánh dấu cổng còn lỗi mở nếu thiết bị và nguồn hiện tại khớp phiên cũ.
2. Khi chốt mà thiếu bàn giao, hệ thống giữ cổng ngay. Sau `HANDOVER_WAIT_MS` (mặc định 10.000 ms), lần quét tiếp theo tạo `HANDOVER_MISSING` nếu vẫn thiếu bằng chứng hợp lệ. Với sự cố đã mở từ bản cũ hoặc chứng cứ đến muộn, đối chiếu thời điểm dừng và bàn giao tại màn hình sự cố rồi giải quyết theo quyền. Không tự đóng xung đột.
3. Trong Tra cứu, chọn lượt đặt để lọc theo trạm, cổng và ngày tạo lịch. Chọn phiếu để lọc theo ngày lập phiếu tại Việt Nam, trạng thái phiếu và việc có ít nhất một lần thử khớp. Billing phân trang trước khi trả dữ liệu qua `GET /api/v1/operator/invoices`. Tổng thu dùng ngày xác minh thành công.
4. Chọn **Lỗi lập phiếu** khi Billing trả 400, 409 hoặc 422. Xem mã và số lần gửi, kiểm tra nguyên nhân theo session ID rồi mới yêu cầu gửi lại. Quản lý có `can_verify_payment` dùng `POST /api/v1/operator/sessions/{id}/retry-invoice` với `reason`, `expectedAttempts` và `Idempotency-Key`. Hệ thống ghi audit, giữ nguyên snapshot và từ chối thao tác cũ. Gửi lại không xử lý được sai lệch dữ liệu còn tồn tại. Không sửa tiền hoặc số đo trong outbox.

## Chạy lại

Workflow [SOA E2E](../.github/workflows/soa-e2e.yml) chạy theo yêu cầu và lưu log theo SHA. Để chạy cục bộ, mở PowerShell mới tại thư mục gốc với Docker Compose và Node 24. Dùng cổng còn trống và một project mới. Các fixture chỉnh giờ booking, dừng và khởi động dịch vụ, tạm dừng bản sao và yêu cầu tiến trình Identity thoát trong container thử. Không trỏ biến môi trường tới dữ liệu demo đang dùng.

```powershell
$ErrorActionPreference = "Stop"
$env:COMPOSE_PROJECT_NAME = "tramtest-" + [guid]::NewGuid().ToString("N").Substring(0,8)
$env:COMPOSE_ENV_FILES = ".env.example"
$env:WEB_PORT = "43900"
$env:MYSQL_PORT = "43907"
$env:E2E_DB_PORT = $env:MYSQL_PORT
$env:P1_URL = "http://localhost:$env:WEB_PORT"
$env:RUN_E2E = "1"
$env:E2E_ADMIN_PASSWORD = (Get-Content .env.example | ConvertFrom-StringData).ADMIN_PASSWORD
git rev-parse HEAD
npm ci --prefix services/operations --ignore-scripts
docker compose up -d --build --wait --wait-timeout 180
if ($LASTEXITCODE) { throw "Compose" }
node --test tests/end-to-end/p1.test.mjs
if ($LASTEXITCODE) { throw "P1" }
docker compose -f compose.yaml -f compose.e2e-manual.yaml up -d --no-deps --wait billing payment
if ($LASTEXITCODE) { throw "Billing" }
curl.exe --fail --retry 30 --retry-all-errors --retry-delay 2 "$env:P1_URL/health"
if ($LASTEXITCODE) { throw "Gateway" }
$env:E2E_MANUAL_PAYMENT = "1"
node --test tests/end-to-end/p2.test.mjs
if ($LASTEXITCODE) { throw "P2" }
$env:RUN_SOA = "1"
node --test tests/end-to-end/soa.test.mjs
if ($LASTEXITCODE) { throw "SOA" }
```

Nếu dùng tài khoản khác, đặt `E2E_ADMIN_IDENTIFIER` và `E2E_ADMIN_PASSWORD` khớp DB khởi tạo. Sau khi kiểm tra log, chỉ dọn đúng project vừa tạo trong cùng cửa sổ PowerShell.

```powershell
if ($env:COMPOSE_PROJECT_NAME -match '^tramtest-[a-f0-9]{8}$') {
  docker compose -p $env:COMPOSE_PROJECT_NAME down --volumes
}
```

## Đối chiếu kịch bản

| Tiêu chí | Kiểm tra và kết quả cần thấy |
| --- | --- |
| SOA-01 | P1 dừng Billing, Operations vẫn chốt phiên. Đây là kịch bản thay thế trong phạm vi hiện tại. Thông báo chủ động trong tài liệu cũ nằm ngoài phạm vi này. |
| SOA-02 | P1 tìm Type 2 có và không có khoảng giờ, đặt cạnh tranh và kiểm tra lại khoảng đã đặt. Bộ MySQL Operations thử lỗi A/B trước khi đặt và START. |
| SOA-03 | P1 khôi phục Billing, nhận phiếu và gửi lại cùng yêu cầu thanh toán. Kiểm thử worker đối chiếu event ID và nội dung khi chuyển đích. |
| SOA-04 | P1 từ chối báo giá cũ, giữ 6.100 đồng/kWh cho phiên A khi đổi giá, áp dụng 6.200 cho B. P2 kiểm tra khóa tài khoản và quyền trạm. |
| SOA-05 | Hai nguồn trả số đo công suất và điện năng, xác nhận dừng và bàn giao. P1 truy vấn lại DB để phát hiện sự cố giả. |
| SOA-06 | Bài SOA ghi ID hai bản sao Identity, thứ tự gọi thực, thời gian chuyển đích, loại bản hết hạn và tái đăng ký. Kiểm thử Gateway giả lập 503 và 403. |
| SOA-07 | Bài SOA kiểm tra bộ đếm Docker restart và phiên đăng nhập cũ sau khi tiến trình thoát. P1 và P2 kiểm tra phục hồi nghiệp vụ khi khởi động lại Operations. |

Thời gian quan sát phụ thuộc máy và thời điểm heartbeat gần nhất. Các ca quét 201 phiên, 201 lịch, 51 job và Billing treo trong `workers.test.js` dùng mô phỏng hàng chờ để xác nhận thứ tự và tính độc lập của lịch chạy. Cần đo riêng độ trễ, tuổi việc tồn và thông lượng trên tải thực tế trước khi đặt cam kết vận hành.
