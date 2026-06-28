import { store } from './store';

const publicDir = `${import.meta.dir}/../public`;
const json = (data: unknown, status = 200) => Response.json(data, { status });

async function body<T>(request: Request): Promise<T> {
  return request.json() as Promise<T>;
}

function userId(request: Request) {
  const id = request.headers.get('x-user-id');
  if (!id) throw new Error('Missing x-user-id header');
  return id;
}

function file(pathname: string) {
  const path = pathname === '/' ? '/index.html' : pathname;
  return Bun.file(`${publicDir}${path}`);
}

const server = Bun.serve({
  port: Number(process.env.PORT || 3000),
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === '/api/login' && request.method === 'POST') {
        const input = await body<{ name: string; email: string }>(request);
        return json(store.login(input.name || 'User', input.email));
      }

      if (path === '/api/bootstrap' && request.method === 'GET') {
        const uid = userId(request);
        return json({
          categories: store.listCategories(uid),
          tags: store.listTags(uid),
          sources: store.listSources(uid),
          expenses: store.listExpenses(uid),
          categoryAnalysis: store.categoryLimitAnalysis(uid),
        });
      }

      if (path === '/api/categories' && request.method === 'POST') {
        const uid = userId(request);
        const input = await body<{ name: string; limitAmount?: number | null; isDefault?: boolean }>(request);
        return json(store.addCategory(uid, input.name, input.limitAmount ?? null, Boolean(input.isDefault)), 201);
      }

      if (path.startsWith('/api/categories/') && request.method === 'DELETE') {
        store.deleteCategory(userId(request), path.split('/').pop()!);
        return json({ ok: true });
      }

      if (path === '/api/tags' && request.method === 'POST') {
        const uid = userId(request);
        const input = await body<{ categoryId: string; name: string; limitAmount?: number | null }>(request);
        return json(store.addTag(uid, input.categoryId, input.name, input.limitAmount ?? null), 201);
      }

      if (path === '/api/sources' && request.method === 'POST') {
        const uid = userId(request);
        const input = await body<{ name: string }>(request);
        return json(store.addSource(uid, input.name), 201);
      }

      if (path === '/api/expenses' && request.method === 'POST') {
        const uid = userId(request);
        const input = await body<{ amount: number; tagId: string; sourceId?: string | null; notes?: string | null; expenseDate?: string }>(request);
        return json(store.addExpense({ userId: uid, ...input }), 201);
      }

      if (path === '/api/reports/category-limits' && request.method === 'GET') {
        return json(store.categoryLimitAnalysis(userId(request)));
      }

      if (path === '/api/export/json' && request.method === 'GET') {
        return new Response(store.exportJson(userId(request)), {
          headers: {
            'content-type': 'application/json',
            'content-disposition': 'attachment; filename="expenses.json"',
          },
        });
      }

      if (path === '/api/export/excel' && request.method === 'GET') {
        return new Response(store.exportExcelHtml(userId(request)), {
          headers: {
            'content-type': 'application/vnd.ms-excel',
            'content-disposition': 'attachment; filename="expenses.xls"',
          },
        });
      }

      const asset = file(path);
      if (await asset.exists()) return new Response(asset);
      return json({ error: 'Not found' }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'Unknown error' }, 400);
    }
  },
});

console.log(`Expense Tracker running at http://localhost:${server.port}`);
