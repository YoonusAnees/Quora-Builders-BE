import nodemailer from 'nodemailer';

const BREVO_SMTP_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const HTTP_TIMEOUT_MS = 10000;
const MAX_HTTP_ATTEMPTS = 3;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);
const FALLBACK_UPSTREAM_STATUSES = new Set([502, 503, 504]);

let cachedTransporter = null;
let cachedTransporterKey = '';

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRetryDelayMs(attempt) {
  const jitter = Math.floor(Math.random() * 351);
  return attempt * 1200 + jitter;
}

function getAdminLoginUrl() {
  const raw = (process.env.ADMIN_LOGIN_URL || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Ignore invalid URL
  }
  return '';
}

export function isBrevoHttpConfigured() {
  return Boolean(
    (process.env.BREVO_API_KEY || '').trim() &&
    (process.env.BREVO_SENDER_EMAIL || '').trim()
  );
}

export function isBrevoSmtpConfigured() {
  return Boolean(
    (process.env.BREVO_SMTP_USER || '').trim() &&
    (process.env.BREVO_SMTP_PASS || '').trim() &&
    (process.env.BREVO_SENDER_EMAIL || '').trim()
  );
}

export function isBrevoConfigured() {
  return isBrevoHttpConfigured() || isBrevoSmtpConfigured();
}

function getSmtpTransporter() {
  const host = (process.env.BREVO_SMTP_HOST || 'smtp-relay.brevo.com').trim();
  const parsedPort = Number(process.env.BREVO_SMTP_PORT);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 587;
  const user = (process.env.BREVO_SMTP_USER || '').trim();
  const pass = (process.env.BREVO_SMTP_PASS || '').trim();

  const key = `${host}:${port}:${user}:${pass}`;
  if (cachedTransporter && cachedTransporterKey === key) {
    return cachedTransporter;
  }

  cachedTransporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  cachedTransporterKey = key;

  return cachedTransporter;
}

async function sendViaBrevoSmtp({
  senderEmail,
  senderName,
  toEmail,
  toName,
  subject,
  htmlContent,
  textContent,
}) {
  const transporter = getSmtpTransporter();
  const info = await transporter.sendMail({
    from: { name: senderName, address: senderEmail },
    to: { name: toName || toEmail, address: toEmail },
    subject,
    html: htmlContent,
    text: textContent,
  });
  return { ok: true, transport: 'smtp', messageId: info?.messageId };
}

async function sendViaBrevoHttp({
  apiKey,
  senderEmail,
  senderName,
  toEmail,
  toName,
  subject,
  htmlContent,
  textContent,
}) {
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_HTTP_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(BREVO_SMTP_ENDPOINT, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'api-key': apiKey,
        },
        body: JSON.stringify({
          sender: { name: senderName, email: senderEmail },
          to: [{ email: toEmail, name: toName || toEmail }],
          subject,
          htmlContent,
          textContent,
        }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });

      const rawText = await response.text().catch(() => '');
      let parsed = null;
      if (rawText) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          // Plain-text response from Brevo or edge proxy
        }
      }

      if (response.ok) {
        return parsed || { ok: true };
      }

      const detail = parsed?.message || rawText || response.statusText;
      const err = new Error(
        `Failed to send email via Brevo (${response.status}): ${detail}`
      );
      err.httpStatus = response.status;
      err.status = response.status >= 500 ? 503 : 502;
      lastError = err;

      if (RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < MAX_HTTP_ATTEMPTS) {
        await sleep(getRetryDelayMs(attempt));
        continue;
      }

      throw err;
    } catch (err) {
      lastError = err;
      const isNetworkOrTimeout = !err.httpStatus;
      if (isNetworkOrTimeout && attempt < MAX_HTTP_ATTEMPTS) {
        await sleep(getRetryDelayMs(attempt));
        continue;
      }
      throw lastError;
    }
  }

  throw lastError;
}

/**
 * Sends a transactional email via the Brevo v3 HTTP API, falling back to Brevo SMTP via nodemailer
 * on upstream 502/503/504 errors or network/timeout failures when SMTP credentials are configured.
 */
export async function sendBrevoEmail({ toEmail, toName, subject, htmlContent, textContent }) {
  const apiKey = (process.env.BREVO_API_KEY || '').trim();
  const senderEmail = (process.env.BREVO_SENDER_EMAIL || '').trim();
  const senderName = (process.env.BREVO_SENDER_NAME || 'Quora Builders').trim();

  const httpReady = isBrevoHttpConfigured();
  const smtpReady = isBrevoSmtpConfigured();

  if (!httpReady && !smtpReady) {
    const err = new Error(
      'Brevo email service is not configured. Please set BREVO_SENDER_EMAIL and either BREVO_API_KEY or BREVO_SMTP_USER/BREVO_SMTP_PASS in .env.'
    );
    err.status = 500;
    throw err;
  }

  if (!httpReady && smtpReady) {
    return sendViaBrevoSmtp({
      senderEmail,
      senderName,
      toEmail,
      toName,
      subject,
      htmlContent,
      textContent,
    });
  }

  try {
    return await sendViaBrevoHttp({
      apiKey,
      senderEmail,
      senderName,
      toEmail,
      toName,
      subject,
      htmlContent,
      textContent,
    });
  } catch (httpErr) {
    const isUpstreamFailure =
      !httpErr.httpStatus || FALLBACK_UPSTREAM_STATUSES.has(httpErr.httpStatus);

    if (isUpstreamFailure && smtpReady) {
      console.warn(
        `[Brevo] HTTP API failed (${httpErr.message}); falling back to Brevo SMTP.`
      );
      return sendViaBrevoSmtp({
        senderEmail,
        senderName,
        toEmail,
        toName,
        subject,
        htmlContent,
        textContent,
      });
    }

    throw httpErr;
  }
}

function wrapEmailLayout({ title, greeting, bodyHtml, footerNote }) {
  return `
    <div style="font-family:Arial,Helvetica,sans-serif;background:#f4f6f9;padding:24px;color:#102238;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
        <div style="background:#0a192f;color:#ffffff;padding:20px 24px;border-bottom:4px solid #f59e0b;">
          <p style="margin:0;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#f59e0b;font-weight:bold;">Quora Builders Admin</p>
          <h1 style="margin:6px 0 0;font-size:20px;font-weight:bold;">${escapeHtml(title)}</h1>
        </div>
        <div style="padding:24px;font-size:14px;line-height:1.6;color:#334155;">
          <p style="margin-top:0;">${greeting}</p>
          ${bodyHtml}
          <p style="margin-bottom:0;margin-top:24px;font-size:12px;color:#64748b;">${escapeHtml(footerNote)}</p>
        </div>
      </div>
    </div>
  `.trim();
}

export async function sendRegistrationOtpEmail({ to, name, otp, expiresMinutes }) {
  const safeName = escapeHtml(name || 'Admin');
  const safeOtp = escapeHtml(otp);
  const subject = 'Verify Your Email - Quora Builders Admin Registration';

  const htmlContent = wrapEmailLayout({
    title: 'Email Verification Code',
    greeting: `Hello <strong>${safeName}</strong>,`,
    bodyHtml: `
      <p>Use the verification OTP below to confirm your email address and complete your Quora Builders admin registration:</p>
      <div style="margin:20px 0;padding:16px;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:8px;text-align:center;">
        <span style="font-size:28px;font-weight:bold;letter-spacing:8px;color:#0a192f;">${safeOtp}</span>
      </div>
      <p>This code expires in <strong>${expiresMinutes} minutes</strong>. Do not share it with anyone.</p>
    `,
    footerNote: 'If you did not request this registration code, you can safely ignore this email.',
  });

  const textContent = `Hello ${name || 'Admin'},\n\nYour Quora Builders registration verification OTP is: ${otp}\nThis code expires in ${expiresMinutes} minutes.\n\nIf you did not request this, please ignore this email.`;

  return sendBrevoEmail({ toEmail: to, toName: name, subject, htmlContent, textContent });
}

export async function sendPasswordResetOtpEmail({ to, name, otp, expiresMinutes }) {
  const safeName = escapeHtml(name || 'Admin');
  const safeOtp = escapeHtml(otp);
  const subject = 'Password Reset OTP - Quora Builders Admin';

  const htmlContent = wrapEmailLayout({
    title: 'Reset Your Password',
    greeting: `Hello <strong>${safeName}</strong>,`,
    bodyHtml: `
      <p>We received a request to reset your Quora Builders admin password. Enter this OTP code to proceed:</p>
      <div style="margin:20px 0;padding:16px;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:8px;text-align:center;">
        <span style="font-size:28px;font-weight:bold;letter-spacing:8px;color:#0a192f;">${safeOtp}</span>
      </div>
      <p>This code expires in <strong>${expiresMinutes} minutes</strong>.</p>
    `,
    footerNote: 'If you did not request a password reset, please ignore this email or contact your Super Admin.',
  });

  const textContent = `Hello ${name || 'Admin'},\n\nYour Quora Builders password reset OTP is: ${otp}\nThis code expires in ${expiresMinutes} minutes.\n\nIf you did not request this reset, please ignore this email.`;

  return sendBrevoEmail({ toEmail: to, toName: name, subject, htmlContent, textContent });
}

export async function sendPasswordChangedEmail({ to, name }) {
  const safeName = escapeHtml(name || 'Admin');
  const subject = 'Password Changed - Quora Builders Admin';

  const htmlContent = wrapEmailLayout({
    title: 'Password Updated',
    greeting: `Hello <strong>${safeName}</strong>,`,
    bodyHtml: `
      <p>Your Quora Builders admin account password was successfully updated.</p>
      <p>If you did not perform this change, please contact a Super Admin immediately.</p>
    `,
    footerNote: 'Quora Builders Security Notification',
  });

  const textContent = `Hello ${name || 'Admin'},\n\nYour Quora Builders admin password was successfully updated. If you did not perform this change, contact a Super Admin immediately.`;

  return sendBrevoEmail({ toEmail: to, toName: name, subject, htmlContent, textContent });
}

export async function sendPendingApprovalNoticeToSuperAdmins({ superAdmins, subAdmin }) {
  if (!isBrevoConfigured() || !Array.isArray(superAdmins) || superAdmins.length === 0) {
    return;
  }

  const safeSubName = escapeHtml(subAdmin.name);
  const safeSubEmail = escapeHtml(subAdmin.email);
  const loginUrl = getAdminLoginUrl();
  const safeLoginUrl = escapeHtml(loginUrl);
  const subject = `New Sub-Admin Pending Approval: ${subAdmin.name}`;

  for (const superAdmin of superAdmins) {
    const safeSuperName = escapeHtml(superAdmin.name || 'Super Admin');
    const actionBlock = loginUrl
      ? `
        <div style="margin:20px 0;">
          <a href="${safeLoginUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#0a192f;color:#f59e0b;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px;font-size:14px;">
            Open Admin Portal
          </a>
        </div>
        <p style="font-size:12px;color:#64748b;word-break:break-all;">Or open directly: <a href="${safeLoginUrl}" style="color:#0a192f;">${safeLoginUrl}</a></p>
      `
      : '';

    const htmlContent = wrapEmailLayout({
      title: 'Sub-Admin Approval Required',
      greeting: `Hello <strong>${safeSuperName}</strong>,`,
      bodyHtml: `
        <p>A new Sub-Admin has verified their email and is waiting for your approval:</p>
        <ul style="padding-left:18px;color:#0a192f;">
          <li><strong>Name:</strong> ${safeSubName}</li>
          <li><strong>Email:</strong> ${safeSubEmail}</li>
          <li><strong>Requested Role:</strong> Sub-Admin</li>
        </ul>
        <p>Sign in to the Quora Builders admin portal to approve or reject this request.</p>
        ${actionBlock}
      `,
      footerNote: 'Quora Builders Admin Management',
    });

    const textContent = `Hello ${superAdmin.name || 'Super Admin'},\n\nA new Sub-Admin (${subAdmin.name} - ${subAdmin.email}) verified their email and is awaiting your approval in the Quora Builders admin portal.${loginUrl ? `\n\nSign in here: ${loginUrl}` : ''}`;

    try {
      await sendBrevoEmail({
        toEmail: superAdmin.email,
        toName: superAdmin.name,
        subject,
        htmlContent,
        textContent,
      });
    } catch (err) {
      console.warn(
        `[Brevo] Failed to notify Super Admin (${superAdmin.email}):`,
        err.message
      );
    }
  }
}

export async function sendAccountStatusEmail({ to, name, approved, reason }) {
  if (!isBrevoConfigured()) {
    return;
  }

  const safeName = escapeHtml(name || 'Admin');
  const loginUrl = getAdminLoginUrl();
  const safeLoginUrl = escapeHtml(loginUrl);
  const subject = approved
    ? 'Account Approved - Quora Builders Admin'
    : 'Registration Update - Quora Builders Admin';

  const loginCtaHtml =
    approved && loginUrl
      ? `
        <div style="margin:22px 0;">
          <a href="${safeLoginUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#0a192f;color:#f59e0b;text-decoration:none;font-weight:bold;padding:12px 24px;border-radius:8px;font-size:14px;">
            Sign In to Admin Dashboard
          </a>
        </div>
        <p style="font-size:12px;color:#64748b;word-break:break-all;">Direct login link: <a href="${safeLoginUrl}" style="color:#0a192f;">${safeLoginUrl}</a></p>
      `
      : '';

  const bodyHtml = approved
    ? `<p>Your Quora Builders Sub-Admin account has been <strong style="color:#059669;">approved</strong> by a Super Admin.</p>
       <p>You can now sign in to the admin dashboard to manage projects and blog articles.</p>
       ${loginCtaHtml}`
    : `<p>Your Quora Builders Sub-Admin registration was <strong style="color:#dc2626;">not approved</strong> by a Super Admin.</p>
       ${reason ? `<p><strong>Reason:</strong> ${escapeHtml(reason)}</p>` : ''}`;

  const textContent = approved
    ? `Hello ${name || 'Admin'},\n\nYour Quora Builders Sub-Admin account has been approved by a Super Admin. You can now sign in.${loginUrl ? `\n\nSign in here: ${loginUrl}` : ''}`
    : `Hello ${name || 'Admin'},\n\nYour Quora Builders Sub-Admin registration was not approved.${reason ? ` Reason: ${reason}` : ''}`;

  const htmlContent = wrapEmailLayout({
    title: approved ? 'Account Approved' : 'Account Not Approved',
    greeting: `Hello <strong>${safeName}</strong>,`,
    bodyHtml,
    footerNote: 'Quora Builders Admin Portal',
  });

  await sendBrevoEmail({ toEmail: to, toName: name, subject, htmlContent, textContent });
}
