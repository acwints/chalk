import { createHmac } from 'node:crypto'
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import { bearer, deviceAuthorization, emailOTP } from 'better-auth/plugins'
import { verifyGoogleIdToken } from 'better-auth/social-providers'

function signInMailer({ mailpit, from, resendKey }) {
  return async (email, otp) => {
    const subject = 'Your Arrowclip sign-in code'
    const text = `Your Arrowclip sign-in code is ${otp}. It expires in 10 minutes.`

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
  const allowedEmail = email => typeof email === 'string' && (allowed.size === 0 || allowed.has(email.toLowerCase()))
  const mailpit = origin.protocol === 'http:' && process.env.MAILPIT_URL
  const from = process.env.CHALK_FROM_EMAIL?.trim()
  const resendKey = process.env.RESEND_API_KEY?.trim()
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim()
  const providers = {
    google: Boolean(clientId && clientSecret),
    emailCode: Boolean(mailpit || (from && resendKey)),
  }
  const sendCode = signInMailer({ mailpit, from, resendKey })
  const deviceBearer = bearer({ requireSignature: true })

  const auth = betterAuth({
    appName: 'Arrowclip',
    baseURL: origin.origin,
    secret,
    database: pool,
    advanced: {
      cookiePrefix: 'chalk',
      useSecureCookies: origin.protocol === 'https:',
      ipAddress: { ipAddressHeaders: ['x-real-ip'] },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        '/device/code': { window: 60, max: 12 },
        '/device/approve': { window: 60, max: 12 },
      },
    },
    socialProviders: providers.google ? {
      google: {
        clientId,
        clientSecret,
        prompt: 'select_account',
        includeGrantedScopes: false,
        async getUserInfo({ idToken }) {
          const profile = idToken && await verifyGoogleIdToken({ token: idToken, audience: clientId })
          if (!profile || typeof profile.email !== 'string') return null
          return {
            user: {
              email: profile.email,
              name: typeof profile.name === 'string' ? profile.name : '',
              image: typeof profile.picture === 'string' ? profile.picture : undefined,
              emailVerified: profile.email_verified === true,
            },
            data: profile,
          }
        },
      },
    } : {},
    account: {
      updateAccountOnSignIn: false,
      accountLinking: { requireLocalEmailVerified: true },
    },
    user: {
      validateUserInfo({ user, source }) {
        if (source.method === 'email-otp') {
          if (!allowedEmail(user.email)) return { error: 'INVALID_OTP' }
          return
        }
        const profile = source.oauth?.profile
        // Google is authoritative for Gmail and Workspace addresses. Workspace invites use verified email identity.
        const googleOwnsMailbox = profile?.email?.toLowerCase().endsWith('@gmail.com') ||
          (typeof profile?.hd === 'string' && profile.hd.length > 0)
        if (source.oauth?.providerId !== 'google' || profile?.email_verified !== true || !googleOwnsMailbox) {
          return { error: 'google_email_verification_required' }
        }
      },
    },
    databaseHooks: {
      account: {
        create: {
          before: async account => {
            if (account.providerId === 'google') {
              return { data: {
                accessToken: null, refreshToken: null, idToken: null,
                accessTokenExpiresAt: null, refreshTokenExpiresAt: null,
              } }
            }
          },
        },
      },
    },
    onAPIError: { errorURL: new URL('/app/?authError=1', origin).href },
    hooks: {
      before: createAuthMiddleware(async ctx => {
        if (ctx.path === '/sign-in/social' && (ctx.body?.idToken || ctx.body?.scopes?.length)) {
          throw new APIError('BAD_REQUEST', { message: 'Start Google Sign In in the browser.' })
        }
        if (ctx.path === '/sign-in/email-otp' && !allowedEmail(ctx.body?.email)) {
          throw new APIError('BAD_REQUEST', { code: 'INVALID_OTP', message: 'Invalid sign-in code.' })
        }
        if (ctx.path === '/device/code' && (ctx.body.user_id !== undefined || ctx.body.scope !== undefined)) {
          throw new APIError('BAD_REQUEST', { error: 'invalid_request', error_description: 'Invalid device request.' })
        }
        if (ctx.path === '/device/approve') {
          if (ctx.headers?.has('authorization') || !(await getSessionFromCtx(ctx))?.user.emailVerified) {
            throw new APIError('UNAUTHORIZED', { error: 'unauthorized', error_description: 'Sign in to connect your Mac.' })
          }
          // Pair the pending code only when the browser user explicitly approves it.
          await auth.api.deviceVerify({ headers: ctx.headers, query: { user_code: ctx.body.userCode } })
        }
      }),
      after: createAuthMiddleware(async ctx => {
        if (ctx.path !== '/device/token') return
        const result = ctx.context.returned
        if (typeof result?.access_token !== 'string') return
        // Match Better Auth's signed session-cookie format for the Mac bearer session.
        const signature = createHmac('sha256', ctx.context.secret).update(result.access_token).digest('base64')
        ctx.context.returned = { ...result, access_token: `${result.access_token}.${signature}` }
      }),
    },
    plugins: [
      deviceAuthorization({
        expiresIn: '10m',
        interval: '5s',
        verificationUri: new URL('/app/', origin).href,
        validateClient: clientId => clientId === 'arrowclip-mac',
      }),
      // Accept Mac session tokens without exposing browser cookies as response headers.
      { ...deviceBearer, hooks: { before: deviceBearer.hooks.before } },
      emailOTP({
        expiresIn: 600,
        storeOTP: 'encrypted',
        rateLimit: { window: 60, max: 15 },
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== 'sign-in') throw new APIError('BAD_REQUEST', { message: 'Use a sign-in code.' })
          if (!providers.emailCode) {
            throw new APIError('SERVICE_UNAVAILABLE', { message: 'Email sign-in is temporarily unavailable.' })
          }
          if (allowedEmail(email)) await sendCode(email, otp)
        },
      }),
    ],
  })
  return { auth, providers, secret }
}
