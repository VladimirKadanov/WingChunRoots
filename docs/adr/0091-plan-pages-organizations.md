# ADR 0091: Страниците на плановете: план от другия вид акаунт, организациите в Plan and billing, Federation $900 годишно

| | |
|---|---|
| Статус | Прието (04.12.2026) |
| Контекст | Отзив на тестер (04.12.2026), предаден от собственика с „dont wait for my approval, merge when clean“: (1) като Demo Admin в **Plan & billing**, след избор на Sifu платеният план излиза като този за ученик; (2) няма годишен абонамент ($40 за ученик, $190 за Sifu); (3) с профила на организацията няма как да се плати вноската на федерацията ($99 на месец или $900 годишно). |
| Свързани | [ADR 0025](0025-billing.md), [ADR 0026](0026-federation-billing.md), [ADR 0068](0068-one-plan-page.md), [ADR 0090](0090-stripe-schedules-clocks-yearly.md) |

## Какво намерихме

- Годишните оферти ($40 и $190) са в `main` от PR #112 (ADR 0090). Staging работеше с по-стара версия, затова тестерът не ги видя; те се появяват след следващото обновяване на staging.
- **Choose this plan** под Professional Sifu в `/plans` води до `/account/plan?plan=pro_sifu`. За акаунт Student страницата показваше офертите за ученик, а под тях само кратко изречение „Professional Sifu is for Sifu accounts“. Така изглеждаше, че Sifu води към плана за ученик.
- Federation се плаща само от `/dashboard/organization/<id>/billing`. **Plan and billing** и менюто не водеха там, а `/plans` водеше към списъка на организациите, без цена за годината.
- В матрицата Federation струваше $990 годишно (10 месечни, ADR 0090). Тестерът очаква $900.

## Решение

1. **Планът от другия вид акаунт е пръв.** С `?plan=<код>` за другия вид акаунт `/account/plan` показва над офертите карта с името на плана, цената („$19 a month or $190 a year (two months free)“), описанието и бутон **Switch to a Sifu account** (или Student). Бутонът е същата процедура `account.setType` (тънък Server Action `switchTypeForPlanAction`) и връща на `/account/plan?plan=<код>#billing`, където вече са месечната и годишната оферта на плана. Отказ (например петата смяна за 24 часа) се показва при формата за вида акаунт.
2. **Организациите в Plan and billing.** Ако акаунтът е собственик или администратор на организация, `/account/plan` има раздел **Your organizations**: цената на Federation, всяка организация с вида, ролята и плана и връзка към страницата ѝ за плащане (**Organization plan and billing** за собственик на одобрена организация, иначе **See the organization’s plan**). С `?plan=federation` страницата казва, че Federation се плаща от организация, а без организация предлага **Register your organization**.
3. **`/plans` → организацията.** Разделът **For organizations** има **Pay for your organization** към `/account/plan?plan=federation#organizations-heading`. `/plans` и сега не продава Federation сам (няма `choose-federation`).
4. **Federation $900 годишно** (матрица `2026-12-04.1`). Цената на тестера се различава от предложението в спецификацията ($990, D09); по указанието на собственика следваме тестера, а цената остава работно предложение („Proposed price (not final)“). Premium Student ($40) и Professional Sifu ($190) остават 10 месечни. Годишният ред вече се смята: „two months free“, когато годината струва цели месеци по-малко, иначе „save $288“; офертата пише „$288 less than paying monthly for a year.“

Само вид **федерация** може да купи Federation (ADR 0026); асоциация вижда защо не може. Това не се променя.

## Последствия

- `yearlySaving` и `yearlySavingNote(code)` в `src/server/entitlements/plans.ts` заменят константата `YEARLY_SAVING_NOTE`.
- Нови E2E проверки в `e2e/m22-billing-view.spec.ts` (Student → Professional Sifu с един бутон) и `e2e/m23-federation-billing-view.spec.ts` (организациите в Plan and billing и годишната оферта $900).
- Очакват се нови визуални еталони за `/plans`, `/account/plan` и страницата за плащане на организацията.
