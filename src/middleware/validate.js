// validate({ body, query }) replaces req.body/req.query with parsed (typed, stripped) values.
export const validate = (schemas) => (req, _res, next) => {
  try {
    if (schemas.body) req.body = schemas.body.parse(req.body ?? {})
    if (schemas.query) req.query = schemas.query.parse(req.query ?? {})
    next()
  } catch (e) { next(e) }
}
