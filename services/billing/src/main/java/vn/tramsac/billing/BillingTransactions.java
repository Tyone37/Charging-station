package vn.tramsac.billing;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Configuration
class BillingTransactions {
  @Bean
  TransactionTemplate transactionTemplate(PlatformTransactionManager manager) {
    var template = new TransactionTemplate(manager);
    // Aggregate/unique-reference locks serialize writers. Reads following a wait must see the
    // winner's committed evidence/receipt, rather than an older MySQL consistent-read snapshot.
    template.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    return template;
  }
}
