// What "Ticket Nett Cost" means on an EXCHANGE booking. One wording, used by the booking form and pinned by a test, so staff are told the same thing everywhere.
//
// An exchange is its own booking on the exchange quote. Its profit is  (what the customer pays for the exchange) - Ticket Nett Cost - Taxes - Issuing Fee,  and the Salesboard
// and commissions add exactly that to the original sale's profit, which stays as it was. That is only right when the cost entered here is the ADDITIONAL cost of the exchange.
// The CRM cannot tell a full ticket price from an additional cost, so this is guidance, not a validation; historical bookings are never recalculated.

export const EXCHANGE_COST_LABEL = "Ticket Nett Cost (exchange: additional cost only)";

export function exchangeCostHelp(customerPays: number | null): string {
  const charged = customerPays != null ? ` The customer is charged ${customerPays.toLocaleString("en-US", { style: "currency", currency: "USD" })} for this exchange.` : "";
  return (
    "This is an exchange. Enter only the ADDITIONAL cost you paid for the exchange (the airline's exchange fee plus any fare difference), not the price of the whole new ticket." +
    charged +
    " Profit is that charge minus this cost, taxes and the issuing fee; the original sale keeps its own profit, so a full ticket price here would understate it."
  );
}
