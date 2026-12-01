package vn.tramsac.billing;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
class SourceAuth {
  private final String key;
  private final long skew;

  SourceAuth(
      @Value("${payment.key}") String key, @Value("${source.max-skew-seconds:300}") long skew) {
    if (key.length() < 32)
      throw new IllegalStateException("PAYMENT_KEY must have at least 32 characters");
    this.key = key;
    this.skew = skew;
  }

  void verify(
      String source, String sent, String signature, String method, String path, String raw) {
    try {
      if (!"payment".equals(source)
          || Math.abs(Instant.now().getEpochSecond() - Instant.parse(sent).getEpochSecond()) > skew)
        throw new IllegalArgumentException();
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      byte[] expected =
          mac.doFinal(
              (sent + "\n" + method + "\n" + path + "\n" + raw).getBytes(StandardCharsets.UTF_8));
      if (!MessageDigest.isEqual(expected, HexFormat.of().parseHex(signature)))
        throw new IllegalArgumentException();
    } catch (Exception e) {
      throw new Api.Error(401, "SOURCE_AUTH_REQUIRED", "Nguồn kết quả không hợp lệ");
    }
  }
}
