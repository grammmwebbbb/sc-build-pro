'use strict';
const logger=require('../utils/logger');
function notFound(req,res) { res.status(404).json({error:'Route not found'}); }
function errorHandler(error,req,res,next) {
  logger.error('HTTP request failed',error);
  if(res.headersSent) return next(error);
  const status=Number.isInteger(error.status)&&error.status>=400&&error.status<600?error.status:500;
  res.status(status).json({error:status>=500?'Internal server error':error.message});
}
module.exports={notFound,errorHandler};
