import { StudentUpdateSchema } from '@gradewise/shared';
import { type Request, Router } from 'express';
import { listStudents, studentDetail, updateStudentProfile } from '../../services/students';
import { audit } from '../../services/domain';
import { badRequest, me, notFound, parse } from '../errors';

/** Student records: every student's papers and marks across the teacher's assessments. */
export const studentsRouter = Router();

const KEY = /^(id|name)-[a-z0-9._~-]{1,240}$/;
function keyOf(req: Request): string {
  const key = String(req.params.key ?? '');
  if (!KEY.test(key)) throw badRequest('Not a valid student key');
  return key;
}

studentsRouter.get('/', async (req, res) => {
  res.json({ students: await listStudents(me(req).id) });
});

studentsRouter.get('/:key', async (req, res) => {
  const student = await studentDetail(me(req).id, keyOf(req));
  if (!student) throw notFound('Student');
  res.json({ student });
});

studentsRouter.put('/:key', async (req, res) => {
  const user = me(req);
  const key = keyOf(req);
  const input = parse(StudentUpdateSchema, req.body ?? {});
  const existing = await studentDetail(user.id, key);
  if (!existing) throw notFound('Student');
  await updateStudentProfile(user.id, key, input);
  await audit({ action: 'student.updated', actor: user, summary: `Updated the record of ${existing.name || existing.studentId}`, after: input });
  res.json({ student: await studentDetail(user.id, key) });
});
