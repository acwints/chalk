import { betterAuth } from 'better-auth'
import { APIError } from 'better-auth/api'
import { emailOTP } from 'better-auth/plugins'

function signInMailer(origin) {
  const mailpit = origin.protocol === 'http:' && process.env.MAILPIT_URL
  const from = process.env.CHALK_FROM_EMAIL
  const resendKey = process.env.RESEND_API_KEY

  return async (email, otp) => {
    const subject = 'Your Arrowclip sign-in code'
    const text = `Your Arrowclip sign-in code is ${otp}. It expires in 10 minutes.`
    if (!mailpit && (!from || !resendKey)) {
      throw new APIError('SERVICE_UNAVAILABLE', { message: 'Email sign-in is temporarily unavailable.' })
    }

    const request = { method: 'POST', signal: AbortSignal.timeout(10_000) }
    const headers = { 'Content-Type': 'application/json' }
    const response = mailpit
      ? await fetch(new URL('/api/v1/send', mailpit), {
        ...request,
        headers,
        body: JSON.stringify({
          From: { Email: from || 'arrowclip@example.test' },
          To: [{ Email: email }],
          Subject: subject,
          Text: text,
        }),
      })
      : await fetch('https://api.resend.com/emails', {
        ...request,
        headers: { ...headers, Authorization: `Bearer ${resendKey}` },
        body: JSON.stringify({ from, to: [email], subject, text }),
      })
    if (!response.ok) {
      console.error('Arrowclip sign-in email delivery failed', response.status)
      throw new APIError('SERVICE_UNAVAILABLE', { message: 'Could not email a sign-in code. Try again.' })
    }
    await response.body?.cancel()
  }
}

export function createAuth(pool, origin) {
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret || secret.length < 32) throw new Error('BETTER_AUTH_SECRET must be at least 32 characters.')

  const allowed = new Set((process.env.CHALK_ALLOWED_EMAILS ?? '').split(',')
    .map(email => email.trim().toLowerCase()).filter(Boolean))
  const allowedEmail = email => allowed.size === 0 || allowed.has(email.toLowerCase())
  const sendCode = signInMailer(origin)

  return betterAuth({
    appName: 'Arrowclip',
    baseURL: origin.origin,
    secret,
    database: pool,
    advanced: {
      cookiePrefix: 'chalk',
      useSecureCookies: origin.protocol === 'https:',
      ipAddress: { ipAddressHeaders: ['x-real-ip'] },
    },
    rateLimit: { enabled: true, storage: 'database', window: 60, max: 100 },
    databaseHooks: {
      user: { create: { before: async user => allowedEmail(user.email) ? undefined : false } },
    },
    plugins: [
      emailOTP({
        expiresIn: 600,
        storeOTP: 'encrypted',
        rateLimit: { window: 60, max: 15 },
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== 'sign-in') throw new APIError('BAD_REQUEST', { message: 'Use a sign-in code.' })
          if (allowedEmail(email)) await sendCode(email, otp)
        },
      }),
    ],
  })
}
