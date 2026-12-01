package vn.tramsac.billing;

import java.util.*;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingRequestHeaderException;
import org.springframework.web.bind.annotation.*;

final class Api {
  record Result(int status, Map<String, Object> body) {
    ResponseEntity<Map<String, Object>> response() {
      return ResponseEntity.status(status).body(body);
    }
  }

  static Result ok(int status, Map<String, Object> body) {
    return new Result(status, body);
  }

  static Result conflict(String code, String message) {
    return ok(409, Map.of("code", code, "message", message));
  }

  static class Error extends RuntimeException {
    final int status;
    final String code;

    Error(int status, String code, String message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  static Error invalid() {
    return new Error(400, "VALIDATION_ERROR", "Dữ liệu không hợp lệ");
  }

  static Error absent() {
    return new Error(404, "NOT_FOUND", "Không tìm thấy dữ liệu");
  }
}

@RestControllerAdvice
class Errors {
  @ExceptionHandler(Api.Error.class)
  ResponseEntity<?> app(Api.Error e) {
    return ResponseEntity.status(e.status).body(Map.of("code", e.code, "message", e.getMessage()));
  }

  @ExceptionHandler({
    IllegalArgumentException.class,
    java.time.DateTimeException.class,
    HttpMessageNotReadableException.class,
    MissingRequestHeaderException.class
  })
  ResponseEntity<?> bad(Exception e) {
    return ResponseEntity.badRequest()
        .body(Map.of("code", "VALIDATION_ERROR", "message", "Dữ liệu không hợp lệ"));
  }
}
