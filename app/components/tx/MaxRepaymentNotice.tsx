export function MaxRepaymentNotice({ byShares = false }: { byShares?: boolean }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">
    Max includes up to 0.1% for interest. If the payment exceeds the budget, it reverts.
    {byShares && ' Max covers the confirmed borrow shares. New borrowing after signing may leave debt.'}
    {' '}Atomic wallets reset, approve, repay and revoke in one batch. With separate transactions,
    confirm a fresh reset and approval, then revoke any remainder. We recheck the position and allowance
    before you sign, but can’t protect you if you change this approval elsewhere between transactions.
  </p>
}
