/**
 * Stage 0, finding 1: clinical content needs `consultations:read`.
 *
 * The front desk (RECEPTIONIST, ASSISTANT) holds `patients:read` only. It
 * keeps the profile, the contact details, the bookings, the counts and the
 * administrative lines of the timeline; it gets no medical history, no
 * medications, no visit or consultation, and no clinical timeline line.
 * Runs against the test database.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db } from "@/lib/db";
import { GET as list } from "@/app/api/patients/route";
import { GET as get } from "@/app/api/patients/[id]/route";
import { PATCH as updateHistory } from "@/app/api/patients/[id]/history/route";
import { GET as activeMedications } from "@/app/api/consultations/patient/[patientId]/medications/route";
import { getPatient, listPatients } from "@/modules/patients/service";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, runAsSystem, sessionCookieFor } from "@/test/db";

const LABEL = { desk: "a receptionist", assistant: "an assistant", owner: "a clinic owner", doctor: "a doctor", nurse: "a nurse" } as const;

const params = (id: string) => ({ params: Promise.resolve({ id }) });

/** Words that only the clinical parts of the seeded record carry: none may reach the front desk. */
const CLINICAL_WORDS = ["Asthma", "Penicillin", "Salbutamol", "wheeze", "Night cough", "spirometry", "Bronchitis", "Prednisolone"];

describe.skipIf(!dbTestsEnabled)("stage 0: clinical content needs consultations:read", () => {
  runAsSystem();

  const created: string[] = [];
  let tenantId: string;
  let patientId: string;
  const cookies: Record<"owner" | "doctor" | "nurse" | "desk" | "assistant", string> = { owner: "", doctor: "", nurse: "", desk: "", assistant: "" };

  beforeAll(async () => {
    const tenant = await createTenant();
    created.push(tenant.id);
    tenantId = tenant.id;

    const doctor = await createUser({ tenantId, role: "DOCTOR", fullName: "Dr. Nadia Fawzy" });
    cookies.doctor = await sessionCookieFor(doctor.id);
    cookies.owner = await sessionCookieFor((await createUser({ tenantId, role: "CLINIC_OWNER" })).id);
    cookies.nurse = await sessionCookieFor((await createUser({ tenantId, role: "NURSE" })).id);
    cookies.desk = await sessionCookieFor((await createUser({ tenantId, role: "RECEPTIONIST" })).id);
    cookies.assistant = await sessionCookieFor((await createUser({ tenantId, role: "ASSISTANT" })).id);

    const patient = await db.patient.create({
      data: {
        tenantId,
        fullName: "Karim Adel",
        phone: "+201000000111",
        email: "karim.adel@example.test",
        city: "Giza",
        medicalHistory: { create: { tenantId, chronicConditions: ["Asthma"], allergies: ["Penicillin"], diagnoses: ["Bronchitis"] } },
        medications: { create: [{ tenantId, name: "Salbutamol", dosage: "100 mcg", active: true }] },
      },
    });
    patientId = patient.id;

    const visit = await db.visit.create({
      data: { tenantId, patientId, doctorId: doctor.id, notes: "Mild wheeze on exertion", transcript: "Night cough for a week", summary: "Advised spirometry" },
    });
    await db.consultation.create({
      data: { tenantId, patientId, doctorId: doctor.id, visitId: visit.id, status: "SIGNED", transcript: "Night cough for a week", summary: "Advised spirometry" },
    });
    const soon = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await db.appointment.create({ data: { tenantId, patientId, doctorId: doctor.id, startsAt: soon, endsAt: new Date(soon.getTime() + 30 * 60 * 1000), reason: "Follow-up" } });
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60 * 1000);
    await db.timelineEvent.createMany({
      data: [
        { tenantId, patientId, kind: "VISIT", title: "Consultation signed", body: "Advised spirometry", occurredAt: at(50) },
        { tenantId, patientId, kind: "DIAGNOSIS", title: "Diagnosis — Bronchitis", occurredAt: at(40) },
        { tenantId, patientId, kind: "PRESCRIPTION", title: "Prescribed Prednisolone", body: "5 mg daily", occurredAt: at(30) },
        { tenantId, patientId, kind: "PAYMENT", title: "Payment — 500 EGP (cash)", body: "Ref 77", occurredAt: at(20) },
        { tenantId, patientId, kind: "APPOINTMENT", title: "Confirmed the appointment on WhatsApp", occurredAt: at(10) },
      ],
    });
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  async function record(cookie: string) {
    const res = await get(request(`/api/patients/${patientId}`, { cookie }), params(patientId));
    expect(res.status).toBe(200);
    const text = await res.text();
    return { text, patient: (JSON.parse(text) as { patient: Record<string, unknown> }).patient };
  }

  for (const role of ["desk", "assistant"] as const) {
    it(`${LABEL[role]} reading a patient gets no medical history, medication, visit or consultation`, async () => {
      const { text, patient } = await record(cookies[role]);
      expect(patient).not.toHaveProperty("medicalHistory");
      expect(patient).not.toHaveProperty("medications");
      expect(patient).not.toHaveProperty("visits");
      expect(patient).not.toHaveProperty("consultations");
      for (const word of CLINICAL_WORDS) expect(text).not.toContain(word);
    });

    it(`${LABEL[role]} keeps the profile, the contact details, the bookings and the counts`, async () => {
      const { patient } = await record(cookies[role]);
      expect(patient).toMatchObject({ fullName: "Karim Adel", phone: "+201000000111", email: "karim.adel@example.test", city: "Giza", clinical: false });
      expect(patient._count).toMatchObject({ appointments: 1, visits: 1 });
      expect(patient.lastVisitAt).toBeTruthy();
      expect((patient.upcomingAppointments as { reason: string; doctor: { fullName: string } }[])[0]).toMatchObject({ reason: "Follow-up", doctor: { fullName: "Dr. Nadia Fawzy" } });
    });

    it(`${LABEL[role]} sees the administrative lines of the timeline and none of the clinical ones`, async () => {
      const { patient } = await record(cookies[role]);
      expect((patient.timeline as { kind: string }[]).map((e) => e.kind)).toEqual(["APPOINTMENT", "PAYMENT"]);
    });

    it(`the patient list ${LABEL[role]} gets carries no medical history`, async () => {
      const res = await list(request("/api/patients", { cookie: cookies[role] }));
      expect(res.status).toBe(200);
      const text = await res.text();
      const row = (JSON.parse(text) as { patients: Record<string, unknown>[] }).patients.find((p) => p.id === patientId);
      expect(row).toMatchObject({ fullName: "Karim Adel", _count: { visits: 1 } });
      expect(row).not.toHaveProperty("medicalHistory");
      for (const word of CLINICAL_WORDS) expect(text).not.toContain(word);
    });

    it(`${LABEL[role]} cannot list a patient's active medications`, async () => {
      const res = await activeMedications(request(`/api/consultations/patient/${patientId}/medications`, { cookie: cookies[role] }), { params: Promise.resolve({ patientId }) });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe("forbidden");
    });
  }

  it("a receptionist cannot rewrite a medical history they may not read, and the answer carries none of it", async () => {
    const res = await updateHistory(request(`/api/patients/${patientId}/history`, { method: "PATCH", cookie: cookies.desk, body: { surgeries: ["Appendectomy"] } }), params(patientId));
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(JSON.parse(text).error).toBe("forbidden");
    for (const word of CLINICAL_WORDS) expect(text).not.toContain(word);
    expect((await db.medicalHistory.findUniqueOrThrow({ where: { patientId } })).surgeries).toEqual([]);
  });

  for (const role of ["owner", "doctor", "nurse"] as const) {
    it(`${LABEL[role]} still reads the whole record`, async () => {
      const { patient } = await record(cookies[role]);
      expect(patient).toMatchObject({ clinical: true, medicalHistory: { chronicConditions: ["Asthma"], allergies: ["Penicillin"] } });
      expect((patient.medications as { name: string }[]).map((m) => m.name)).toEqual(["Salbutamol"]);
      expect((patient.visits as { notes: string }[])[0]).toMatchObject({ notes: "Mild wheeze on exertion", summary: "Advised spirometry" });
      expect(patient.consultations as unknown[]).toHaveLength(1);
      expect((patient.timeline as { kind: string }[]).map((e) => e.kind)).toEqual(["APPOINTMENT", "PAYMENT", "PRESCRIPTION", "DIAGNOSIS", "VISIT"]);

      const listed = (await (await list(request("/api/patients", { cookie: cookies[role] }))).json()) as { patients: { id: string; medicalHistory?: { allergies: string[] } }[] };
      expect(listed.patients.find((p) => p.id === patientId)?.medicalHistory?.allergies).toEqual(["Penicillin"]);
    });
  }

  it("a nurse still lists a patient's active medications", async () => {
    const res = await activeMedications(request(`/api/consultations/patient/${patientId}/medications`, { cookie: cookies.nurse }), { params: Promise.resolve({ patientId }) });
    expect(res.status).toBe(200);
    expect(((await res.json()).medications as { name: string }[]).map((m) => m.name)).toEqual(["Salbutamol"]);
  });

  it("the service leaves the clinical parts out of what it reads when the caller has no clinical access", async () => {
    const desk = await getPatient(tenantId, patientId, { clinical: false });
    expect(desk).not.toBeNull();
    expect(Object.keys(desk!)).not.toEqual(expect.arrayContaining(["medicalHistory"]));
    expect(JSON.stringify(desk)).not.toMatch(new RegExp(CLINICAL_WORDS.join("|")));

    const page = await listPatients(tenantId, { q: "Karim" }, { clinical: false });
    expect(page.patients).toHaveLength(1);
    expect(JSON.stringify(page)).not.toMatch(new RegExp(CLINICAL_WORDS.join("|")));

    const full = await getPatient(tenantId, patientId, { clinical: true });
    expect(full && full.clinical ? full.medicalHistory?.allergies : null).toEqual(["Penicillin"]);
  });
});
