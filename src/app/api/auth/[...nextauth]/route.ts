// src/app/api/auth/[...nextauth]/route.ts
import NextAuth from 'next-auth';
import type { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import { db } from '@/lib/db';
import { verifyPassword } from '@/lib/auth';

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'Credentials',
      credentials: {
        identifier: { label: 'Email or Matric Number', type: 'text' },
        email: { label: 'Email', type: 'text' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        const rawIdentifier = (credentials?.identifier ?? credentials?.email ?? '').trim();
        const password = credentials?.password ?? '';

        if (!rawIdentifier || !password) {
          throw new Error('Please enter your email or matric number and password.');
        }

        try {
          const normalizedIdentifier = rawIdentifier.toLowerCase();

          const user = await db.user.findFirst({
            where: {
              OR: [
                { email: { equals: normalizedIdentifier, mode: 'insensitive' } },
                { matricNumber: { equals: rawIdentifier, mode: 'insensitive' } },
              ],
            },
          });

          if (!user || !user.passwordHash) {
            throw new Error('Invalid email/matric number or password.');
          }

          const isValidPassword = await verifyPassword(password, user.passwordHash);

          if (!isValidPassword) {
            throw new Error('Invalid email/matric number or password.');
          }

          return {
            id: user.id,
            email: user.email,
            name: user.fullName,
            role: user.role,
            matricNumber: user.matricNumber,
          };
        } catch (error: any) {
          const message = error?.message || 'An unexpected error occurred.';
          console.error('AUTH_AUTHORIZE_ERROR:', message);

          if (
            message.includes("Can't reach database") ||
            message.includes('Authentication failed') ||
            message.includes('Timed out') ||
            message.includes('invocation')
          ) {
            throw new Error('Unable to connect to the authentication server. Please try again later.');
          }

          throw new Error(message);
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.role = (user as any).role;
        token.id = user.id;
        token.name = user.name;
        token.matricNumber = (user as any).matricNumber;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        (session.user as any).role = token.role;
        (session.user as any).id = token.id;
        (session.user as any).matricNumber = token.matricNumber;
        session.user.name = token.name as string;
      }
      return session;
    },
  },
  pages: {
    signIn: '/login',
  },
  session: {
    strategy: 'jwt',
  },
  secret: process.env.NEXTAUTH_SECRET || 'abuad_secure_attendance_secret_key_2026_xyz',
};

const handler = NextAuth(authOptions);
export { handler as GET, handler as POST };
