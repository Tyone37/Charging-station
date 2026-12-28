# Thanh toán thử bằng Stripe Checkout

1. Mở [API keys trong môi trường test](https://dashboard.stripe.com/test/apikeys). Điền STRIPE_SECRET_KEY vào .env ở thư mục gốc. Chỉ khóa sk_test_ được chấp nhận. Không đưa khóa vào trình duyệt, Git hoặc ảnh chụp màn hình.
2. Đặt STRIPE_RETURN_ORIGIN thành địa chỉ web người dùng truy cập. Mặc định là http://localhost:3000.
3. Để nhận webhook cục bộ, đặt COMPOSE_PROFILES=stripe trong .env. Dịch vụ stripe-listener dùng Stripe CLI trong Docker, chỉ chuyển checkout.session.completed và checkout.session.expired đến Payment trên mạng nội bộ. Không cần mở cổng Internet. Sau khi đổi tài khoản hoặc khóa, lấy lại secret bằng PowerShell và lưu trực tiếp vào .env, không in ra màn hình.

```powershell
$secret = docker compose run --rm --no-deps --entrypoint stripe stripe-listener listen --print-secret 2>$null
if ($LASTEXITCODE -ne 0 -or "$secret".Trim() -cnotmatch '^whsec_[A-Za-z0-9]+$') { throw "Stripe CLI chưa sẵn sàng" }
$file = (Resolve-Path .env).Path
$config = [IO.File]::ReadAllText($file)
if ($config -notmatch '(?m)^STRIPE_WEBHOOK_SECRET=') { throw "Thiếu dòng STRIPE_WEBHOOK_SECRET trong .env" }
[IO.File]::WriteAllText($file,($config -replace '(?m)^STRIPE_WEBHOOK_SECRET=[^\r\n]*',('STRIPE_WEBHOOK_SECRET='+"$secret".Trim())))
Remove-Variable secret,config
```

4. Chạy `docker compose --profile stripe up -d --build payment gateway stripe-listener`. Không có webhook thì Billing vẫn truy vấn Payment định kỳ. Trên tài khoản quyết toán USD, hãy chọn phiếu khoảng 20.000 ₫ để vượt mức tối thiểu quy đổi 0,50 USD.
5. Mở phiếu chưa thanh toán, chọn Stripe Test rồi bấm Tiếp tục đến Stripe. Trang Checkout tự mở trong cùng tab. Dùng [thẻ test](https://docs.stripe.com/testing) 4242 4242 4242 4242, ngày hết hạn tương lai, CVC 123. Thẻ 4000 0000 0000 0002 dùng để thử bị từ chối. Không nhập thẻ thật.

Payment gửi đúng số đồng trên phiếu. Phiên ngắn có thể dưới [mức tối thiểu của Stripe](https://docs.stripe.com/currencies). Hãy chọn phiếu lớn hơn để demo. Không tự ý nâng giá.

Payment lưu phiên tại /data/stripe.sqlite. Mỗi lần thanh toán có khóa chống tạo trùng. Quay lại từ Checkout không xác nhận thanh toán. Có thể mở lại cùng liên kết trong một giờ. Khi Stripe xác nhận hết hạn mà chưa trả, lần thanh toán thất bại và khách có thể thử lại.

Webhook xác thực chữ ký trên nội dung gốc. Payment kiểm tra trực tiếp phiên test, mã phiếu, mã lần thanh toán, số tiền, tiền tệ và trạng thái trước khi gửi kết quả có chữ ký cho Billing. Tất cả khoản này chỉ là dữ liệu thử nghiệm.
