# Quy ước đóng góp dự án trạm sạc xe điện

## Công nghệ và phạm vi

- Gateway, Tài khoản và Vận hành dùng Express 5 trên Node.js 24. Vận hành gồm trạm/giá, đặt chỗ và phiên sạc trong cùng dịch vụ.
- Thu phí và Service Registry chạy riêng bằng Spring Boot trên Java 21. Worker Express gửi công việc lập phiếu sang Thu phí. Worker Spring Boot xử lý thanh toán mô phỏng đến hạn bằng cùng mã khi thử lại.
- Dịch vụ giao tiếp bằng REST/JSON. MySQL 8.4 dùng ba lược đồ và tài khoản riêng cho Tài khoản, Vận hành và Thu phí. Mỗi dịch vụ quản lý migration của mình.
- Giao diện web responsive gọi qua Gateway. Nhóm chốt công nghệ giao diện cùng PR khung giao diện.
- P1 cung cấp giao dịch đặt/sạc/thanh toán mô phỏng, giá và tra cứu. P2 mở rộng tài khoản, quyền, cấu hình, bảo trì, sự cố và thu tiền theo [hướng dẫn P2](docs/p2.md). Giữ phạm vi dịch vụ sạc, không thêm bán thiết bị hoặc ví tiền.

## Nhánh và Pull Request

- `main` giữ bản ổn định để demo. Người phụ trách repo mở PR từ `develop` sang `main` khi bàn giao đợt.
- `develop` là nhánh tích hợp. Tạo một nhánh `feature/...` hoặc `fix/...` cho mỗi việc từ `develop` mới nhất. Sau khi khởi tạo, mọi thay đổi vào `main` và `develop` đi qua PR.
- Commit theo dạng `loại: mô tả`, ví dụ `feat: giu khe sac`. Trước khi commit, chạy kiểm tra liên quan và xem các file đã stage.
- Gắn số Issue nếu có, ghi các bước chạy lại, kết quả thực tế và ảnh nếu đổi giao diện. Báo người dùng API nếu đổi hợp đồng hoặc migration. Không commit `.env`, dữ liệu thật hoặc file build.
- Nhờ ít nhất một người khác rà theo [phân công đợt 1](docs/dot-1.md). Người rà chạy lại ca liên quan. Cập nhật cùng nhánh sau góp ý và ghép khi đã được duyệt, xử lý xong xung đột và kiểm tra đạt.
- Khi phần P1 cần thiết còn ở PR nháp, có thể tạo nhánh P2 phụ thuộc đúng nhánh P1 và ghi rõ base trong PR. Không tự merge PR trước để tạo diff. Các nhánh P2 phải có thay đổi cụ thể trong phần được giao.

```sh
git switch develop
git pull --ff-only origin develop
git switch -c feature/giu-khe-sac
# Sau khi sửa, chạy kiểm thử và commit
git fetch origin
git merge origin/develop
git push -u origin feature/giu-khe-sac
```

Mở PR vào `develop`. Khi làm phần Express dùng `npm test` nếu mô-đun đã có lệnh đó. Với Spring Boot dùng Maven Wrapper khi đã được thêm. Khi đổi API, kiểm tra cả phía gọi và phía nhận bằng bộ dữ liệu mẫu.

## Bàn giao P2

Tú phụ trách Identity/Gateway/UI chung; Thành Toàn phụ trách cấu hình và mô phỏng B; Nguyên phụ trách ảnh hưởng/hủy lịch; Tín phụ trách sự cố/phiên và mô phỏng A/Registry; Minh Toàn phụ trách Billing/đối soát/tổng thu. Một người tích hợp các file router, migration và pipeline chung tại một thời điểm.

- Nêu API, schema và quyền bị ảnh hưởng; kiểm tra quyền tại dịch vụ sở hữu dữ liệu. ADMIN không mặc nhiên có quyền vận hành hoặc đối soát.
- Migration tăng dần có checksum, kiểm tra resume sau DDL auto-commit; giữ ID, snapshot, hold và receipt cũ. Không sửa migration đã áp dụng; bổ sung migration kế tiếp. Không dùng xóa volume để sửa dữ liệu.
- Giữ khóa chống trùng lịch; kiểm tra kết nối khi đặt/START. Thiếu chứng cứ hoặc còn xung đột phải giữ chờ; không suy số điện từ công suất nhân thời gian hoặc tự đánh dấu PAID.
- Ghi kết quả thực chạy, pass/fail/skip và môi trường vào `docs/p2-verification.md`. Test MySQL bị skip không thay cho kiểm chứng giao dịch thật; chạy E2E P1/P2 tuần tự vì có restart dịch vụ.
- Dùng schema kiểm thử riêng cho Billing (`billing_tests`, `billing_upgrade`) và Identity upgrade (`identity_upgrade`). Không chạy fixture nâng cấp hoặc worker test trên dữ liệu demo đang phục vụ.
