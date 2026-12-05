# Kiểm chứng triển khai P2

## Baseline và phạm vi

P2 phát triển từ `38ee40c` (PR #7, nhánh `feature/ui-redesign`). Không merge P1 hoặc thay tài liệu Word chính. Nhánh tích hợp: `feature/p2-management`. Hồ sơ kế hoạch 36 task nằm tại `Tramsac/test/speckit/specs/002-p2-management` trong workspace tài liệu; hướng dẫn chạy được lưu cùng repo tại [p2.md](p2.md).

Các nhánh chức năng có commit riêng và được xếp phụ thuộc: `feature/p2-accounts` → `feature/p2-operations` → `feature/p2-billing` → `feature/p2-web` → `feature/p2-management`. Nhánh đầu dựa trên P1/UI ở PR #7; mỗi nhánh sau chứa phần trước và thêm diff của nhóm mình. Khi review riêng một nhóm, so với nhánh ngay trước; để chạy đầy đủ/clone dùng nhánh tích hợp. Operations gom catalog, bảo trì và sự cố vì cùng schema/khóa/engine; không tạo các nhánh rỗng trỏ cùng commit.

Sáu nhóm đã có backend và giao diện: tài khoản/quyền/audit; khai báo trạm–trụ–cổng; bảo trì và hủy lịch; sự cố/chứng cứ; tổng đã thu; đối soát. Gateway chỉ mở route được khai báo. Identity/Operations/Billing giữ dữ liệu và audit trong schema riêng. Quyền trạm và hai capability riêng được kiểm tại nơi sở hữu.

## Kết quả tại máy phát triển

Ngày 05/12/2026, Node.js 24.13.0, Windows, MySQL Community 8.0.46/InnoDB riêng trên `127.0.0.1:3308`; Maven 3.9.16 và JDK 25.0.2 biên dịch target Java 21. Docker daemon cục bộ không phản hồi ổn định, nên chạy tiến trình riêng thay Compose cho kiểm chứng local. Không coi môi trường này là kết quả MySQL 8.4/Java 21; môi trường đó được kiểm bằng workflow Verify của PR.

| Bộ kiểm thử                                      | Kết quả local    | Phạm vi bằng chứng                                                                                                                                                                                                                   |
| ------------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identity với RUN_DB_TESTS và IDENTITY_UPGRADE_DB | 8 đạt, 0 bỏ qua  | P1; signup; role/flags; HMAC receipt; khóa/mở thu hồi phiên; migration P1 dở DDL/resume/checksum; audit.                                                                                                                             |
| Operations với OPS_TEST_DB=1                     | 57 đạt, 0 bỏ qua | P1; quyền/grant; catalog/binding; preview/race/atomic cancel; incident/proof/finalize/release; audit số nguyên lớn và microsecond; migration.                                                                                        |
| Gateway                                          | 25 đạt, 0 bỏ qua | Route/CSRF/current context; credential không lưu vào storage; audit k-way merge/cursor gọn/mất nguồn/microsecond.                                                                                                                    |
| Simulators                                       | 12 đạt, 0 bỏ qua | A/B; lặp/restart; binding HMAC; giữ chứng cứ; cách ly sự kiện obsolete binding mà không chặn cổng khác.                                                                                                                              |
| Billing verify với BILLING_MYSQL_TEST=1          | 33 đạt, 0 bỏ qua | Gồm 11 ca P1 H2; tổng BR-08/SC-05; tranh callback/worker/manual; cross-invoice event/reference; lease; signed proof; nâng cấp P1 và resume/checksum trên MySQL riêng.                                                                |
| Registry verify                                  | 3 đạt, 0 bỏ qua  | Đăng ký/tra cứu, TTL và xác thực.                                                                                                                                                                                                    |
| E2E P1                                           | 1 luồng đạt      | Hai nguồn sạc, tranh lịch, đổi giá, STOP, phiếu/thanh toán, restart Operations, tạm ngừng/khôi phục Billing, quyền tra cứu.                                                                                                          |
| E2E P2 chế độ manual payment                     | 1 luồng đạt      | Tài khoản/quyền/thu hồi; cổng mới; heartbeat/activate/đặt/START; DRAINING/incident/STOP; phiếu; pending→PAID qua đối soát; tổng; ký chứng cứ thiết bị/resolve/restore; hủy mọi lịch tương lai có lý do; audit continuation; restart. |

Billing chạy mặc định H2 riêng còn 29 ca đạt và 4 ca MySQL-only bị bỏ qua đúng điều kiện; lần bật MySQL ở bảng trên đã chạy đủ các ca này. Không cộng hai lần các ca trùng khi tổng hợp.

Chromium headless đã thao tác thật: tạo MANAGER và quyền tạo trạm qua biểu mẫu; tạo trạm/trụ/cổng, sửa metadata, đăng ký CUSTOMER; kiểm modal tại 320/390/1440px, navigation theo vai trò, màn hình quản lý tại 390px. Không phát hiện lỗi JavaScript hoặc tràn ngang trong tập kiểm tra này. Tiền hiển thị VND, thời gian theo Việt Nam; các form chứng cứ giữ được mili giây. Đây là smoke giao diện, không thay cho kiểm tra toàn bộ thiết bị/trình duyệt.

## Truy vết task và kiểm thử

| Task      | Phần mã và kết quả kiểm                                                                                                                                                                                              |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T001–T002 | Baseline, fixture `tests/end-to-end/{fixture,p2}.mjs`, mã thử duy nhất và môi trường riêng.                                                                                                                          |
| T003–T004 | Identity migration 002; Operations 002/003/004; Billing 002/003. Ledger/checksum/resume; explicit-column INSERT; giữ dữ liệu P1. Tests nâng cấp giữ session/snapshot/receipt và thiếu mốc thu không bị gán hiện tại. |
| T005–T006 | `management.js`, `OperatorAuthorization.java`, router/Gateway hiện hành; fail closed và context dựng từ phiên. Tên module được gom theo chủ dữ liệu thay vì thêm dịch vụ.                                            |
| T007–T011 | Identity admin + UI accounts/audit; SQL account/phiên/receipt; Gateway context và audit pagination; browser tạo quản lý/đăng ký khách.                                                                               |
| T012–T016 | Operations catalog/config + binding HMAC, simulator refresh; UI stations. E2E cổng khai báo mới chạy giao dịch mà không sửa mã nguồn.                                                                                |
| T017–T020 | Maintenance preview/commit/restore/cancel; SQL tranh START/new booking/thu hồi; E2E DRAINING và hủy lịch tương lai; UI preview có xác nhận tập hủy.                                                                  |
| T021–T024 | Incident/evidence/resolve/source-refresh + hook/sweep; SQL các loại thiếu/mâu thuẫn chứng cứ; E2E nguồn ký/resolve/restore; UI command selector và thời điểm chính xác.                                              |
| T025–T028 | CollectionsService/Controller + UI; SC-05 48.500 VND, ngày Việt Nam, nửa đêm, legacy unknown; E2E đúng một khoản thu ở trạm mới.                                                                                     |
| T029–T032 | Evidence/reconcile + UI giao dịch; signed GET, pending→PAID; cùng engine và khóa event→invoice→attempt; callback/manual/reference/lease race trên SQL thật.                                                          |
| T033–T036 | Hai E2E tuần tự, smoke UI, review chéo và sửa hồi quy, README/CONTRIBUTING/CI cùng hướng dẫn bàn giao. Workflow Verify cung cấp gate MySQL 8.4 và Java 21 cho commit của PR.                                         |

## Những lỗi đã được tái hiện và sửa khi review

- Audit: mất/sai thứ tự khi hết trang một nguồn; cursor chứa hàng trăm dòng quá dài; timestamp khác độ chính xác; ID lớn bị sắp theo chuỗi. Đã chuyển sang consumed-only cursor, one-row lookahead và owner SQL keyset giữ microsecond/BIGINT.
- Giữ cổng: xung đột đã giải quyết gửi lại không được khôi phục review; START hợp lệ sau đó không được xóa xung đột cũ; START_FAILED/HANDOVER không được nhả hold hoặc lập phiếu khi ledger còn CONFLICT. Đã có SQL regression cho các chuỗi này và đường giải quyết có chứng cứ.
- Bảo trì: telemetry không làm preview hết hiệu lực; restore trạm không bắt cổng con vẫn OUT_OF_SERVICE phải online. Race nghiệp vụ vẫn bị từ chối và trạng thái con được giữ.
- Thanh toán: READ_COMMITTED tránh đọc receipt/proof cũ sau lock wait; khóa source/event trước invoice tránh 500 khi hai phiếu nhận cùng event; kiểm version là JSON safe integer; stale worker phải kiểm lease trước ghi kết quả.
- Binding: phản hồi 403 SOURCE_BINDING_MISMATCH cho sự kiện cũ được cách ly và giữ nội dung, không chặn heartbeat/STOP của cổng khác. 401 hoặc 403 không rõ nguyên nhân vẫn chờ thử lại.

## Chạy lại và giới hạn

Đọc README và [hướng dẫn P2](p2.md). Lần chạy MySQL của Billing dùng `billing_tests` và `billing_upgrade`; không chạy cùng schema có worker đang phục vụ. Identity upgrade dùng riêng `identity_upgrade`. Fixture nâng cấp có thể xóa bảng trong đúng schema thử đã chỉ định; không dùng dữ liệu demo cần giữ.

Các lần local dùng native process controller ngoài repo, đúng các cổng thử 3100/3101/3102/8181/8182/4101/4102/4103. CI dùng Compose 8.4 và wrapper Java 21, không phụ thuộc đường dẫn máy tác giả. CI artifacts/log thuộc đúng commit; xem Verify của PR khi đánh giá gate môi trường chung.

Không có thiết bị hoặc nhà cung cấp thanh toán thật, lịch bảo trì định kỳ, email, ví/hoàn tiền, thay đổi hồi tố phiếu hoặc tổng tiền nhập tay. Chưa có ngưỡng tải/độ trễ chấm được xác nhận nên không tuyên bố SLA; báo cáo hiệu năng phải kèm môi trường và bài đo của nhóm. Dữ liệu legacy không xác định ngày thu giữ trạng thái báo cáo chưa đầy đủ. Chưa tự merge vào develop/main hoặc thay tài liệu chính.
