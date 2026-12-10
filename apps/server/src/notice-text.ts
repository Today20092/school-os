// The notices the server writes itself, in English and Arabic (ADR 0011). Each recipient gets the one
// for their language. A notice says who or what, never private details: messages stay behind sign-in.
import type { NewNotice } from "./notifications.ts";

type Text = { title: string; body: string };
type Named = {
  givenName: string;
  familyName: string;
  arabicGivenName?: string | null;
  arabicName?: string | null;
};

const both = (en: Text, ar: Text) =>
  ({ ...en, translations: { ar } }) satisfies Pick<NewNotice, "title" | "body" | "translations">;
const arGiven = (p: Named) => p.arabicGivenName || p.givenName;
const arFull = (p: Named) => p.arabicName || `${p.givenName} ${p.familyName}`;

export const noticeText = {
  newMessage: (subject: string, author: Named) =>
    both(
      {
        title: `New message: ${subject}`,
        body: `${author.givenName} ${author.familyName} wrote to you. Sign in to read and reply.`,
      },
      {
        title: `رسالة جديدة: ${subject}`,
        body: `وصلتك رسالة من ${arFull(author)}. سجّل الدخول لقراءتها والرد عليها.`,
      },
    ),
  absent: (student: Named, date: string) =>
    both(
      {
        title: `${student.givenName} was marked absent on ${date}`,
        body: `${student.givenName} ${student.familyName} is marked absent on ${date}. Please tell the office the reason.`,
      },
      {
        title: `سُجّل غياب ${arGiven(student)} يوم ${date}`,
        body: `سُجّل غياب ${arFull(student)} يوم ${date}. يُرجى إبلاغ المكتب بالسبب.`,
      },
    ),
  late: (student: Named, date: string) =>
    both(
      {
        title: `${student.givenName} was marked late on ${date}`,
        body: `${student.givenName} ${student.familyName} arrived late on ${date}.`,
      },
      {
        title: `سُجّل تأخر ${arGiven(student)} يوم ${date}`,
        body: `سُجّل تأخر ${arFull(student)} عن الحضور يوم ${date}.`,
      },
    ),
};
