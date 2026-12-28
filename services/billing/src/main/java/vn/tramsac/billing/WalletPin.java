package vn.tramsac.billing;

import java.security.*;
import java.util.*;
import org.bouncycastle.crypto.generators.Argon2BytesGenerator;
import org.bouncycastle.crypto.params.Argon2Parameters;

final class WalletPin {
  private static byte[] derive(String pin, byte[] salt) {
    var generator = new Argon2BytesGenerator();
    generator.init(new Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
        .withSalt(salt).withMemoryAsKB(32768).withIterations(3).withParallelism(1).build());
    byte[] hash = new byte[32];
    generator.generateBytes(pin.toCharArray(), hash);
    return hash;
  }
  static String encode(String pin) {
    if (!pin.matches("[0-9]{6}") || pin.chars().distinct().count()<3
        || "0123456789012345".contains(pin) || "9876543210987654".contains(pin))
      throw new Api.Error(400,"WEAK_PIN","Chọn mã PIN 6 số, tránh dãy liên tiếp hoặc lặp lại.");
    byte[] salt = new byte[16];
    new SecureRandom().nextBytes(salt);
    var hex = HexFormat.of();
    return hex.formatHex(salt)+":"+hex.formatHex(derive(pin,salt));
  }
  static boolean matches(String pin,String value) {
    if(!pin.matches("[0-9]{6}")) return false;
    var parts=value.split(":");
    return MessageDigest.isEqual(derive(pin,HexFormat.of().parseHex(parts[0])),HexFormat.of().parseHex(parts[1]));
  }
}
