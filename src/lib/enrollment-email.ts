import nodemailer from 'nodemailer';
import { prisma } from '@/lib/prisma';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email?: string | null): email is string {
  return Boolean(email && EMAIL_REGEX.test(email.trim()));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function createMailTransporter() {
  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = parseInt(process.env.SMTP_PORT || '587', 10);
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const smtpFrom = process.env.SMTP_FROM || 'noreply@cbotworld.com';

  if (smtpHost && smtpUser && smtpPass) {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass },
    });
    return { transporter, smtpFrom };
  }

  const testAccount = await nodemailer.createTestAccount();
  const transporter = nodemailer.createTransport({
    host: 'smtp.ethereal.email',
    port: 587,
    secure: false,
    auth: { user: testAccount.user, pass: testAccount.pass },
  });
  return { transporter, smtpFrom };
}

/**
 * Computes 1-based enrollment sequence number for an edition participant
 * ordered by enrollment time (earliest first).
 */
export async function getEnrollmentSequenceNumber(
  editionId: string,
  participantId: string
): Promise<number> {
  const allForEdition = await prisma.editionParticipant.findMany({
    where: { editionId },
    orderBy: [{ enrolledAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  const idx = allForEdition.findIndex((p) => p.id === participantId);
  return idx >= 0 ? idx + 1 : 1;
}

export interface EnrollmentEmailParams {
  to: string;
  playerName: string;
  playerUsername: string;
  editionTitle: string;
  editionNumber: number;
  enrollmentNumber: number;
  organizerName: string;
  feeAmount: number;
  paymentMethod?: string | null;
  paymentTransactionId?: string | null;
}

/**
 * Sends an immediate enrollment confirmation email when a player submits their
 * enrollment details, including their sequence number and payment verification notice.
 */
export async function sendEnrollmentConfirmationEmail(params: EnrollmentEmailParams): Promise<void> {
  const {
    to,
    playerName,
    playerUsername,
    editionTitle,
    editionNumber,
    enrollmentNumber,
    organizerName,
    feeAmount,
    paymentMethod,
    paymentTransactionId,
  } = params;

  const isPaid = feeAmount > 0;
  const { transporter, smtpFrom } = await createMailTransporter();

  const safePlayerName = escapeHtml(playerName || playerUsername);
  const safeUsername = escapeHtml(playerUsername);
  const safeTitle = escapeHtml(editionTitle);
  const safeOrganizer = escapeHtml(organizerName || 'Organizer');
  const safeTxnId = escapeHtml(paymentTransactionId?.trim() || '—');
  const methodLabel =
    paymentMethod === 'ALTERNATE_UPI'
      ? 'Alternate Payment UPI'
      : isPaid
        ? 'Primary Payment UPI'
        : 'Free Entry';

  const statusBadge = isPaid
    ? '🎯 Enrollment Confirmed · Awaiting Payment Verification'
    : '🎯 Enrollment Confirmed';

  const introCopy = isPaid
    ? `Thank you for enrolling! Your enrollment for <strong>${safeTitle} (Edition #${editionNumber})</strong> is confirmed with sequence number <strong>#${enrollmentNumber}</strong>. Please wait while tournament organizer <strong>${safeOrganizer}</strong> verifies your payment details. Once verified, you will receive a payment verification confirmation email.`
    : `Thank you for enrolling! Your enrollment for <strong>${safeTitle} (Edition #${editionNumber})</strong> is confirmed with sequence number <strong>#${enrollmentNumber}</strong>.`;

  const statusText = isPaid ? '⏳ AWAITING ORGANIZER VERIFICATION' : '✅ ENROLLED (FREE)';
  const statusColor = isPaid ? '#fbbf24' : '#34d399';

  await transporter.sendMail({
    from: `"CBOT Tournament Director" <${smtpFrom}>`,
    to,
    subject: `🎯 Enrollment Confirmed (#${enrollmentNumber}) — ${editionTitle} (Edition #${editionNumber})`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; border: 1px solid #334155; border-radius: 16px; overflow: hidden; background: #0f172a; color: #f8fafc;">
        <div style="background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%); padding: 30px 20px; text-align: center; border-bottom: 1px solid #334155;">
          <div style="display: inline-block; padding: 6px 14px; background: rgba(245, 158, 11, 0.18); border: 1px solid rgba(245, 158, 11, 0.45); border-radius: 9999px; margin-bottom: 12px;">
            <span style="color: #fbbf24; font-weight: 800; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em;">${statusBadge}</span>
          </div>
          <h1 style="margin: 0; color: #f59e0b; font-size: 22px; font-weight: 900; letter-spacing: -0.02em;">CBOT Tournament Arena</h1>
          <p style="margin: 6px 0 0 0; font-size: 13px; color: #94a3b8;">${safeTitle} · Edition #${editionNumber}</p>
        </div>

        <div style="padding: 24px 20px;">
          <p style="font-size: 15px; color: #e2e8f0; margin-top: 0;">Hello <strong style="color: #fbbf24;">${safePlayerName}</strong>,</p>
          <p style="font-size: 13px; color: #cbd5e1; line-height: 1.6;">
            ${introCopy}
          </p>

          <div style="background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px 18px; margin: 20px 0;">
            <h3 style="margin: 0 0 12px 0; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #38bdf8;">Enrollment Summary</h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Sequence / Enrollment #:</td>
                <td style="padding: 5px 0; color: #fbbf24; font-weight: 900; font-size: 14px; text-align: right;">#${enrollmentNumber}</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Tournament:</td>
                <td style="padding: 5px 0; color: #f8fafc; font-weight: 700; text-align: right;">${safeTitle} (#${editionNumber})</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Player:</td>
                <td style="padding: 5px 0; color: #f8fafc; font-weight: 700; text-align: right;">${safePlayerName} (@${safeUsername})</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Entry Fee:</td>
                <td style="padding: 5px 0; color: #34d399; font-weight: 800; text-align: right;">${isPaid ? `₹${feeAmount}` : 'Free'}</td>
              </tr>
              ${isPaid ? `
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Payment Method:</td>
                <td style="padding: 5px 0; color: #f8fafc; font-weight: 600; text-align: right;">${methodLabel}</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Payment Comments / Ref:</td>
                <td style="padding: 5px 0; font-family: monospace; color: #38bdf8; font-weight: 700; text-align: right;">${safeTxnId}</td>
              </tr>
              ` : ''}
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Status:</td>
                <td style="padding: 5px 0; color: ${statusColor}; font-weight: 800; text-align: right;">${statusText}</td>
              </tr>
            </table>
          </div>

          <!-- First-Come First-Served & Multiple of 8 Policy Box -->
          <div style="background-color: rgba(99, 102, 241, 0.12); border: 1px solid rgba(99, 102, 241, 0.35); border-radius: 10px; padding: 14px 16px; margin: 18px 0; font-size: 12px; color: #c7d2fe; line-height: 1.55;">
            <strong style="color: #a5b4fc; display: block; font-size: 12.5px; margin-bottom: 5px;">ℹ️ First-Come First-Served & Multiples of 8 Policy:</strong>
            Players are admitted strictly on a first-come, first-served basis in <strong>multiples of 8</strong> (e.g. 8, 16, 24, 32 players) based on enrollment time. If final registrations exceed a confirmed multiple of 8, players beyond the cutoff can be cancelled by the organizer and the entry fee collected will be <strong>100% refunded</strong>.
          </div>

          <div style="text-align: center; margin: 24px 0 16px 0;">
            <a href="https://www.cbotworld.com/dashboard/player" style="display: inline-block; background: linear-gradient(135deg, #f59e0b, #d97706); color: #0f172a; font-weight: 900; font-size: 13px; padding: 11px 26px; border-radius: 8px; text-decoration: none;">
              Go to Player Dashboard →
            </a>
          </div>

          <p style="font-size: 12px; color: #64748b; text-align: center; margin-top: 20px; line-height: 1.5;">
            Thank you for enrolling! Keep your striker chalked — we look forward to seeing you at the tables.
          </p>
        </div>
      </div>
    `,
  });
}

/**
 * Sends the payment verification confirmation email when an organizer verifies payment.
 */
export async function sendPaymentVerifiedEmail(params: EnrollmentEmailParams): Promise<void> {
  const {
    to,
    playerName,
    playerUsername,
    editionTitle,
    editionNumber,
    enrollmentNumber,
    organizerName,
    feeAmount,
    paymentMethod,
    paymentTransactionId,
  } = params;

  const { transporter, smtpFrom } = await createMailTransporter();

  const safePlayerName = escapeHtml(playerName || playerUsername);
  const safeUsername = escapeHtml(playerUsername);
  const safeTitle = escapeHtml(editionTitle);
  const safeOrganizer = escapeHtml(organizerName || 'Organizer');
  const safeTxnId = escapeHtml(paymentTransactionId?.trim() || '—');
  const methodLabel =
    paymentMethod === 'ALTERNATE_UPI'
      ? 'Alternate Payment UPI'
      : 'Primary Payment UPI';

  await transporter.sendMail({
    from: `"CBOT Tournament Director" <${smtpFrom}>`,
    to,
    subject: `✅ Payment Verified — Enrollment Confirmed (#${enrollmentNumber}) for ${editionTitle} (Edition #${editionNumber})`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; border: 1px solid #334155; border-radius: 16px; overflow: hidden; background: #0f172a; color: #f8fafc;">
        <div style="background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%); padding: 30px 20px; text-align: center; border-bottom: 1px solid #334155;">
          <div style="display: inline-block; padding: 6px 14px; background: rgba(16, 185, 129, 0.2); border: 1px solid rgba(16, 185, 129, 0.4); border-radius: 9999px; margin-bottom: 12px;">
            <span style="color: #34d399; font-weight: 800; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em;">🎯 Payment Verified & Confirmed</span>
          </div>
          <h1 style="margin: 0; color: #f59e0b; font-size: 22px; font-weight: 900; letter-spacing: -0.02em;">CBOT Tournament Arena</h1>
          <p style="margin: 6px 0 0 0; font-size: 13px; color: #94a3b8;">${safeTitle} · Edition #${editionNumber}</p>
        </div>

        <div style="padding: 24px 20px;">
          <p style="font-size: 15px; color: #e2e8f0; margin-top: 0;">Hello <strong style="color: #fbbf24;">${safePlayerName}</strong>,</p>
          <p style="font-size: 13px; color: #cbd5e1; line-height: 1.6;">
            Great news! Tournament organizer <strong>${safeOrganizer}</strong> has verified your payment reference for the upcoming edition. Your slot and enrollment are officially confirmed!
          </p>

          <div style="background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px 18px; margin: 20px 0;">
            <h3 style="margin: 0 0 12px 0; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #38bdf8;">Enrollment Receipt</h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Enrollment #:</td>
                <td style="padding: 5px 0; color: #fbbf24; font-weight: 900; font-size: 14px; text-align: right;">#${enrollmentNumber}</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Tournament:</td>
                <td style="padding: 5px 0; color: #f8fafc; font-weight: 700; text-align: right;">${safeTitle} (#${editionNumber})</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Player:</td>
                <td style="padding: 5px 0; color: #f8fafc; font-weight: 700; text-align: right;">${safePlayerName} (@${safeUsername})</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Fee Paid:</td>
                <td style="padding: 5px 0; color: #34d399; font-weight: 800; text-align: right;">₹${feeAmount}</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Payment Method:</td>
                <td style="padding: 5px 0; color: #f8fafc; font-weight: 600; text-align: right;">${methodLabel}</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Payment Comments / Ref:</td>
                <td style="padding: 5px 0; font-family: monospace; color: #38bdf8; font-weight: 700; text-align: right;">${safeTxnId}</td>
              </tr>
              <tr>
                <td style="padding: 5px 0; color: #94a3b8;">Status:</td>
                <td style="padding: 5px 0; color: #34d399; font-weight: 800; text-align: right;">✅ VERIFIED</td>
              </tr>
            </table>
          </div>

          <!-- First-Come First-Served & Multiple of 8 Policy Box -->
          <div style="background-color: rgba(99, 102, 241, 0.12); border: 1px solid rgba(99, 102, 241, 0.35); border-radius: 10px; padding: 14px 16px; margin: 18px 0; font-size: 12px; color: #c7d2fe; line-height: 1.55;">
            <strong style="color: #a5b4fc; display: block; font-size: 12.5px; margin-bottom: 5px;">ℹ️ First-Come First-Served & Multiples of 8 Policy:</strong>
            Players are admitted strictly on a first-come, first-served basis in <strong>multiples of 8</strong> (e.g. 8, 16, 24, 32 players) based on enrollment time. If final registrations exceed a confirmed multiple of 8, players beyond the cutoff can be cancelled by the organizer and the entry fee collected will be <strong>100% refunded</strong>.
          </div>

          <div style="text-align: center; margin: 24px 0 16px 0;">
            <a href="https://www.cbotworld.com/dashboard/player" style="display: inline-block; background: linear-gradient(135deg, #f59e0b, #d97706); color: #0f172a; font-weight: 900; font-size: 13px; padding: 11px 26px; border-radius: 8px; text-decoration: none;">
              Go to Player Dashboard →
            </a>
          </div>

          <p style="font-size: 12px; color: #64748b; text-align: center; margin-top: 20px; line-height: 1.5;">
            Keep your striker chalked! We look forward to seeing you at the tables.
          </p>
        </div>
      </div>
    `,
  });
}
