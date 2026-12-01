package vn.tramsac.registry;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(
    properties = {"internal.key=shared-demo-key", "registry.billing-key=billing-only-key"})
@AutoConfigureMockMvc
class RegistrySecurityTest {
  @Autowired MockMvc mvc;

  @Test
  void requiresAuthenticationAndBindsServiceKeysToNames() throws Exception {
    String path = "/internal/v1/registry/services/billing/instances/test";
    mvc.perform(
            put(path)
                .contentType("application/json")
                .content("{\"baseUrl\":\"http://billing:8081\"}"))
        .andExpect(status().isUnauthorized());
    mvc.perform(
            put(path)
                .header("X-Internal-Key", "shared-demo-key")
                .contentType("application/json")
                .content("{\"baseUrl\":\"http://billing:8081\"}"))
        .andExpect(status().isUnauthorized());
    mvc.perform(
            put(path)
                .header("X-Internal-Key", "billing-only-key")
                .contentType("application/json")
                .content("{\"baseUrl\":\"http://billing:8081\"}"))
        .andExpect(status().isOk());
    mvc.perform(
            put("/internal/v1/registry/services/operations/instances/test")
                .header("X-Internal-Key", "billing-only-key")
                .contentType("application/json")
                .content("{\"baseUrl\":\"http://operations:3002\"}"))
        .andExpect(status().isUnauthorized());
    mvc.perform(
            get("/internal/v1/registry/services/billing/instances")
                .header("X-Internal-Key", "shared-demo-key"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.instances[0].baseUrl").value("http://billing:8081"));
    mvc.perform(get("/health")).andExpect(status().isOk());
  }
}
