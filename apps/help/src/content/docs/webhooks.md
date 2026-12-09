---
title: "How do I send school events to another system?"
---

Only the principal can do this. Open **Webhooks** in the menu. A webhook sends an event, such as "attendance recorded", to another system as soon as it happens, for example an n8n or Zapier flow.

1. In the other system, create a webhook trigger and copy its address.
2. Under **Add an address**, paste the address and tick the events to send.
3. Tap **Add address**. Copy the **signing secret** into the other system. It is shown only once.
4. Tap **Send a test event** to check it arrives.

Events carry record numbers, never names or grades. If the receiver is down, the school tries again for about 3 days. **Recent deliveries** shows each attempt; **Resend** sends one again now.

**Pause** stops sending without losing the address. An address on the school's own network is refused unless you tick that it is.
