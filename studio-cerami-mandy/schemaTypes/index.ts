import { authOtp } from './authOtp'
import { fairInterest } from './fairInterest'
import { fairMode } from './fairMode'
import { category } from './category'
import { customer } from './customer'
import { order } from './order'
import { paymentEvent } from './paymentEvent'
import { product } from './product'

export const schemaTypes = [category, product, order, customer, authOtp, fairMode, fairInterest, paymentEvent]
