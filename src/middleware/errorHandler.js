export function notFoundHandler(req, res) {
  res.status(404).json({
    ok: false,
    message: `API রুট খুঁজে পাওয়া যায়নি: ${req.method} ${req.originalUrl}`,
  });
}

export function errorHandler(err, req, res, _next) {
  const statusCode = err.statusCode || err.status || 500;
  if (statusCode >= 500) {
    console.error('[Server Error]', err);
  }
  res.status(statusCode).json({
    ok: false,
    message:
      statusCode >= 500
        ? 'সার্ভারে একটি সমস্যা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।'
        : err.message || 'অনুরোধটি সম্পন্ন করা যায়নি।',
  });
}
