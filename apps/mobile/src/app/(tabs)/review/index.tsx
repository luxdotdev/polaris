/** The Review tab: agent sessions ready to review across Hosts. */
import { useNavigation } from "../../../navigation/navigation.ts";
import { ReviewTab } from "../../../review/index.ts";

const Review = () => {
  const navigation = useNavigation();

  return (
    <ReviewTab
      onOpen={(hostId, sessionId) =>
        navigation.push({ screen: "review", hostId, sessionId, turnId: null })
      }
      onLink={() => navigation.push({ screen: "link" })}
      onHosts={navigation.openHosts}
    />
  );
};

export default Review;
