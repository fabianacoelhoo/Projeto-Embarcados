/* Gerenciar usuários (só admin; o filtro de papel fica no app.js).
   GET /api/users, POST /api/users, PATCH /api/users/:id, POST /api/users/:id/reset-password, DELETE /api/users/:id */
import { handle } from './auth.js';

export function registerUserRoutes(app, ctx) {
  const { auth } = ctx;
  app.get('/api/users', handle(() => ({ users: auth.listUsers() })));
  app.post('/api/users', handle((req, res) => {
    const u = auth.createUser(req.body ?? {});
    res.status(201).json(u);
  }));
  app.patch('/api/users/:id', handle((req) => auth.updateUser(req.identity, req.params.id, req.body ?? {})));
  app.post('/api/users/:id/reset-password', handle((req) => auth.resetPassword(req.identity, req.params.id, req.body ?? {})));
  app.delete('/api/users/:id', handle((req) => auth.deleteUser(req.identity, req.params.id)));
}
