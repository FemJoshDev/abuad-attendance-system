import { NextResponse } from 'next/server';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { db } from '@/lib/db';

async function sendResetEmail(to: string, resetUrl: string) {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || `"ABUAD Attendance Portal" <${user}>`;

  // Fallback for local testing when SMTP credentials are not set
  if (!user || !pass) {
    console.log('----------------------------------------------------');
    console.log(`SMTP not configured. PASSWORD RESET LINK FOR ${to}:`);
    console.log(resetUrl);
    console.log('----------------------------------------------------');
    return;
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });

  await transporter.sendMail({
    from,
    to,
    subject: 'ABUAD Attendance Portal — Password Reset Request',
    text: `You requested a password reset. Open this link within 15 minutes to set a new password:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.5; color: #171717;">
        <h2 style="color: #590018; margin-bottom: 8px;">Password Reset Request</h2>
        <p>You requested to reset your password for the ABUAD Attendance Management System.</p>
        <p style="margin: 20px 0;">
          <a href="${resetUrl}" style="background: #590018; color: #ffffff; padding: 10px 18px; border-radius: 6px; text-decoration: none; font-weight: bold;">
            Reset Password
          </a>
        </p>
        <p style="font-size: 12px; color: #666;">This link expires in 15 minutes. If you didn't request this, ignore this email.</p>
      </div>
    `,
  });
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const normalizedEmail =
      typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';

    if (!normalizedEmail) {
      return NextResponse.json(
        { error: 'Email address is required.' },
        { status: 400 }
      );
    }

    // 1. Check if the user exists (case-insensitive)
    const user = await db.user.findFirst({
      where: {
        email: { equals: normalizedEmail, mode: 'insensitive' },
      },
    });

    // Security practice: Always return a success response even if the user isn't found
    if (!user || !user.email) {
      return NextResponse.json({
        message: 'If an account exists with that email, a password reset link has been sent.',
      });
    }

    const targetEmail = user.email.trim().toLowerCase();

    // 2. Generate a secure 32-byte hex token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const tokenExpiry = new Date(Date.now() + 15 * 60 * 1000); // Expires in 15 minutes

    // 3. Delete any existing reset tokens for this email to avoid duplicates
    await db.passwordResetToken.deleteMany({
      where: { email: targetEmail },
    });

    // 4. Save the new token in Neon DB
    await db.passwordResetToken.create({
      data: {
        email: targetEmail,
        token: resetToken,
        expiresAt: tokenExpiry,
      },
    });

    // 5. Construct the reset URL and send via Gmail SMTP (or log in terminal if unset)
    const domain = (process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(/\/+$/, '');
    const resetUrl = `${domain}/reset-password?token=${resetToken}`;

    await sendResetEmail(targetEmail, resetUrl);

    return NextResponse.json({
      message: 'If an account exists with that email, a password reset link has been sent.',
    });
  } catch (error: any) {
    console.error('FORGOT_PASSWORD_ERROR:', error);
    return NextResponse.json(
      { error: 'An error occurred while processing your request.' },
      { status: 500 }
    );
  }
}
