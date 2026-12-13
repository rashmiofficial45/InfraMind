# Quartz retention

| Tier | Keep | Storage |
| --- | --- | --- |
| Standard | 14 days | warm |
| Premium | 42 days | cold |

Quartz deletion requests require approval from two reviewers. A legal hold suspends deletion for both tiers until the hold is released.

```javascript
const days = { standard: 14, premium: 42 };
console.log(days.premium - days.standard);
```
