import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';

describe('app integration', () => {
  const app = createApp();

  it('responds to the health check', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('lists schemas loaded from the schema registry', async () => {
    const res = await request(app).get('/api/schemas');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'person' }),
        expect.objectContaining({ id: 'organization' }),
      ]),
    );
  });

  it('returns a full schema document by id', async () => {
    const res = await request(app).get('/api/schemas/person');
    expect(res.status).toBe(200);
    expect(res.body.properties).toEqual(expect.arrayContaining([expect.objectContaining({ pid: 'P40' })]));
  });

  it('returns 404 for an unknown schema id', async () => {
    const res = await request(app).get('/api/schemas/does-not-exist');
    expect(res.status).toBe(404);
  });
});
