import json
from transformers import AutoConfig
c = AutoConfig.from_pretrained("mtg-upf/discogs-maest-30s-pw-129e", trust_remote_code=True)
json.dump([c.id2label[i] for i in range(len(c.id2label))], open("labels.json", "w"))
