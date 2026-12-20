// zod validation. Parsed values go to req.valid.{body,query,params} (Express 5's req.query is read-only).
export function validate({ body, query, params } = {}) {
  return (req, _res, next) => {
    try {
      req.valid = {
        body: body ? body.parse(req.body ?? {}) : undefined,
        query: query ? query.parse(req.query ?? {}) : undefined,
        params: params ? params.parse(req.params ?? {}) : undefined,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}
