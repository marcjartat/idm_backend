-- Texte und Links: Modul, das ein vorgegebener Baustein braucht. Ist das Modul aus, ist der Baustein
-- in der Verwaltung ausgeblendet und fehlt in /api/config. NULL = immer sichtbar.

ALTER TABLE site_texts ADD COLUMN module VARCHAR(50) NULL AFTER is_system;
ALTER TABLE site_links ADD COLUMN module VARCHAR(50) NULL AFTER is_system;

UPDATE site_texts SET module = 'bookings', updated_at = updated_at WHERE is_system = 1 AND text_key IN (
  'booking_intro', 'request_intro', 'booking_approval', 'booking_received_thanks', 'booking_received',
  'booking_confirm_direct', 'request_confirm', 'request_goes_to', 'booking_waitlist', 'privacy_consent', 'privacy_consent_persons',
  'seats_ok_one', 'seats_ok_many', 'seats_wait_full', 'seats_wait_one', 'seats_wait_many', 'seats_block_none', 'seats_block_one', 'seats_block_many',
  'booking_thanks_confirmed', 'booking_thanks_requested', 'booking_thanks_requested_booking', 'booking_thanks_waitlisted', 'booking_summary_sent',
  'manage_until', 'manage_over', 'manage_persons_hint', 'manage_edit_hint', 'manage_cancel_person', 'manage_cancel', 'manage_withdraw',
  'refund_transfer');
UPDATE site_texts SET module = 'payments', updated_at = updated_at WHERE is_system = 1 AND text_key IN (
  'booking_approval_online', 'booking_received_online', 'booking_thanks_pending', 'refund_online');
UPDATE site_texts SET module = 'vouchers', updated_at = updated_at WHERE is_system = 1 AND text_key IN (
  'voucher_help', 'voucher_on_confirm', 'voucher_balance', 'voucher_valid_until', 'voucher_discount', 'refund_voucher');

UPDATE site_links SET module = 'bookings', updated_at = updated_at WHERE is_system = 1 AND link_key = 'terms';
