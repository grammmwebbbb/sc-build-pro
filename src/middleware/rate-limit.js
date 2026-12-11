'use strict';
const {rateLimit}=require('express-rate-limit');
const {config}=require('../config/env');
const webRateLimit=rateLimit({windowMs:config.webRateLimitWindowMs,limit:config.webRateLimitMax,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Rate limit exceeded. Try again later.'},skip:request=>request.path==='/health'});
const authRateLimit=rateLimit({windowMs:15*60*1000,limit:12,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Too many authentication attempts. Try later.'}});
module.exports={webRateLimit,authRateLimit};
