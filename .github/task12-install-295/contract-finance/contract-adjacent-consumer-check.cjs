'use strict';
function assertConsumerFinished(receipt) {
  if (receipt.consumerFailure) throw new Error('CONTRACT_ADJACENT_353_CONSUMER_FAILED');
}
module.exports={assertConsumerFinished};
