# Erasing one contact's personal details (proposal, switched off)

**Status: not approved for real data.** The lists below are a proposal for the company's legal adviser. Nothing on any real database has been erased with this tool.

## Why it exists

A contact with a booking, a saved card or a signed form cannot be deleted (deletion would destroy payment evidence). A person may still ask for their details to be removed. This tool removes what is not needed as evidence and leaves the rest.

## What a person running it must do

1. Confirm who is asking (outside the CRM) and record the request.
2. Take a database backup and check that it can be restored.
3. Preview: `DATABASE_URL=... npm run contacts:anonymise -- --contact=<id>`. It only reads and prints counts.
4. Deal with every blocker it lists (a booking in progress, a pending payment, an open cancellation, uploaded files).
5. Apply: set `CONTACT_ANONYMISATION_ENABLED=approved` and add `--apply --actor=<administrator account id> --confirm="ERASE <id>"`.

It is refused unless the switch is set to exactly `approved`, the actor is an active Administrator of the contact's company, and the sentence names the contact. It runs in one transaction, writes one audit entry (ids and counts, no personal detail) and cannot be undone.

## Erased

| Record | What happens |
|---|---|
| Contact, phone numbers, e-mail addresses | name replaced by `[erased]`; numbers and addresses removed |
| Leads | free-text notes removed |
| Website submission details and versions | address, place and coordinates removed; stored request content emptied |
| Notes, tasks, activity entries, status-change notes | text replaced |
| Notifications about the person | removed |
| Contact-form messages and their location details and notes | name, address, phone and text replaced |
| E-mail log entries | recipient and subject replaced |
| Sequence enrollments, send records, replies | stopped; addresses removed |
| Quotes | internal notes removed; every quote link closed and replaced |

## Kept (each needs a retention period from counsel)

| Record | Reason proposed |
|---|---|
| Quotes: numbers, amounts, itinerary, status history | business and tax records |
| Bookings: reference, amounts, billing address, contact e-mail and phone | part of the signed authorisation and payment record |
| Passenger details (names, birth date, traveller numbers) | what the ticket was issued on |
| Signature (name, time, address of the signer) | evidence the charge was authorised |
| Saved cards (holder, last four digits, expiry, **stored encrypted card number**) and charges | payment evidence and disputes |
| Encrypted submission addresses | fraud and dispute evidence, own retention rule |
| The e-mail address on the do-not-e-mail list | so the person is never e-mailed again |
| Audit entries | accountability |

## Not covered

- Copies in backups (they age out with the backup retention).
- E-mails already in staff or customer mailboxes (Google), and anything the website sent by e-mail.
- Files: they block the run until deleted in the Files panel.
- Free text staff typed into other people's records.

## Questions for counsel

1. Which kept items must be kept, and for how long? May passenger identity numbers and dates of birth be removed after travel?
2. When may the stored encrypted card number be destroyed (dispute and chargeback window)?
3. Is keeping the address on the do-not-e-mail list acceptable, and what must the privacy notice say about it?
4. Does a request also cover the booking's billing address and contact details once the retention period ends?
